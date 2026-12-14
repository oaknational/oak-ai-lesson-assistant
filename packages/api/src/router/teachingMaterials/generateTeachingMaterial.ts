import type { ModerationResult } from "@oakai/core/src/utils/ailaModeration/moderationSchema";
import { moderateWithOakService } from "@oakai/core/src/utils/ailaModeration/oakModerationService";
import { isToxic } from "@oakai/core/src/utils/ailaModeration/safetyResult";
import type { OakPrismaClient } from "@oakai/db";
import { aiLogger } from "@oakai/logger";
import { generateTeachingMaterialModeration } from "@oakai/teaching-materials";
import {
  type GenerateTeachingMaterialInput,
  type TeachingMaterialSchemas,
  teachingMaterialsConfigMap,
} from "@oakai/teaching-materials/src/documents/teachingMaterials/configSchema";
import { UPDATED_OPENAI_MODEL_ID } from "@oakai/teaching-materials/src/aiProviders/openaiProvider";
import { generateTeachingMaterialObject } from "@oakai/teaching-materials/src/documents/teachingMaterials/generateTeachingMaterialObject";
import { materialTypesConfig } from "@oakai/teaching-materials/src/documents/teachingMaterials/materialTypes";
import { baseQuizSchema } from "@oakai/teaching-materials/src/documents/teachingMaterials/sharedSchema";

import type { SignedInAuthObject } from "@clerk/backend/internal";
import * as Sentry from "@sentry/nextjs";
import { pick } from "remeda";

import type { RateLimitInfo } from "../../types";
import { serverSideFeatureFlag } from "../../utils/serverSideFeatureFlag";
import { recordSafetyViolation } from "./safetyUtils";

const log = aiLogger("teaching-materials");

const MODEL_UPDATE_FLAG = "teaching-material-model-update";

/**
 * Deterministically shuffles quiz options within each question while keeping question order stable
 */
function shuffleQuizOptions(quiz: ReturnType<typeof baseQuizSchema.parse>) {
  // Deterministic hash (mirrors approach used in quiz-utils)
  const simpleHash = (str: string) => {
    let hash = 0;
    if (str.length === 0) return hash;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash = hash & hash; // force 32-bit int
    }
    return Math.abs(hash);
  };

  // Shuffle the options within each question deterministically,
  // keeping question order stable.
  const questionsWithShuffledOptions = quiz.questions.map((q) => {
    const shuffledOptions = [...q.options]
      .map((opt) => ({
        ...opt,
        _sortKey: simpleHash(`${q.question}|${opt.text}`),
      }))
      .sort((a, b) => a._sortKey - b._sortKey)
      .map(({ _sortKey, ...opt }) => opt);

    return { ...q, options: shuffledOptions };
  });

  return {
    ...quiz,
    questions: questionsWithShuffledOptions,
  };
}

export type GenerateTeachingMaterialParams = {
  prisma: OakPrismaClient;
  auth: SignedInAuthObject;
  rateLimit: RateLimitInfo;
  userId: string;
  input: GenerateTeachingMaterialInput & {
    lessonId?: string | null;
  };
};

export type GenerateTeachingMaterialResponse = {
  resource: TeachingMaterialSchemas | null;
  moderation: ModerationResult;
  resourceId: string;
};

/**s
 * Generates additional educational material based on the provided input
 */
export async function generateTeachingMaterial({
  prisma,
  userId,
  input,
  auth,
  rateLimit,
}: GenerateTeachingMaterialParams) {
  log.info("Generating additional material");
  const materialTypes = materialTypesConfig[input.documentType];
  const lessonPartsToUse =
    input.source === "aila"
      ? materialTypes.lessonParts
      : materialTypes.owaLessonParts;

  const lesson = pick(input.context.lessonPlan, [
    "title",
    "year",
    "keyStage",
    "subject",
    "topic",
    ...lessonPartsToUse,
  ]);

  log.info(
    "Lesson parts  used in generation",
    JSON.stringify(lessonPartsToUse),
  );
  const useUpdatedModel = await serverSideFeatureFlag(MODEL_UPDATE_FLAG);

  let result: TeachingMaterialSchemas;
  result = await generateTeachingMaterialObject({
    provider: "openai",
    // undefined falls back to the provider's default model
    modelId: useUpdatedModel ? UPDATED_OPENAI_MODEL_ID : undefined,
    parsedInput: {
      documentType: input.documentType,
      context: { ...input.context, lessonPlan: lesson },
    },
  });

  if (!result) {
    const error = new Error(
      `Failed to generate additional material -  Doctype: ${input.documentType} - lessonId ${input.lessonId}`,
    );
    Sentry.captureException(error);
    throw error;
  }

  if (
    input.documentType === "additional-starter-quiz" ||
    input.documentType === "additional-exit-quiz"
  ) {
    const quiz = baseQuizSchema.parse(result);
    result = shuffleQuizOptions(quiz);
  }
  const useOakService =
    process.env.OAK_MODERATION_TEACHING_MATERIALS_V1_PRIMARY === "true";

  let moderation: ModerationResult;
  if (useOakService) {
    const baseUrl = process.env.MODERATION_API_URL;
    if (!baseUrl) {
      throw new Error(
        "MODERATION_API_URL is required when OAK_MODERATION_TEACHING_MATERIALS_V1_PRIMARY is enabled",
      );
    }
    moderation = await moderateWithOakService(JSON.stringify(result), {
      baseUrl,
      protectionBypassSecret:
        process.env.MODERATION_API_BYPASS_SECRET ?? undefined,
    });
  } else {
    moderation = await generateTeachingMaterialModeration({
      input: JSON.stringify(result),
      provider: "openai",
    });
  }

  if (!moderation) {
    const error = new Error(
      `Failed to generate moderation -  Doctype: ${input.documentType} - lessonId ${input.lessonId}`,
    );
    Sentry.captureException(error);
    throw error;
  }

  const { resourceId, adaptsOutputId, documentType } = input;
  const version = teachingMaterialsConfigMap[documentType].version;
  let interaction: { id: string };

  if (resourceId) {
    log.info("Updating existing additional material interaction", {
      resourceId,
      adaptsOutputId,
      documentType,
      version,
    });

    interaction = await prisma.additionalMaterialInteraction.update({
      where: { id: resourceId, userId },
      data: {
        adaptsOutputId: adaptsOutputId ?? null,
        output: result,
        outputModeration: moderation,
        derivedFromId: input.lessonId,
      },
    });
  } else {
    log.info("Creating new additional material interaction", {
      adaptsOutputId,
      documentType,
      version,
    });
    // CREATE: Make new record for adapted materials - adaptsOutputId
    interaction = await prisma.additionalMaterialInteraction.create({
      data: {
        userId,
        config: {
          resourceType: documentType,
          resourceTypeVersion: version,
          adaptation: input.context.refinement,
        },
        adaptsOutputId: adaptsOutputId ?? null,
        output: result,
        outputModeration: moderation,
        derivedFromId: input.lessonId,
      },
    });
  }

  if (isToxic(moderation)) {
    await recordSafetyViolation({
      prisma,
      auth,
      interactionId: interaction.id,
      violationType: "MODERATION",
      userAction: "ADDITIONAL_MATERIAL_GENERATION",
      moderation,
    });

    log.error("Toxic content detected in moderation", moderation);
    return {
      resource: null,
      moderation,
      resourceId: interaction.id,
      rateLimit,
    };
  }

  return {
    resource: result,
    moderation,
    resourceId: interaction.id,
    rateLimit,
  };
}
