import { aiLogger } from "@oakai/logger";

import { ZodError, type ZodType } from "zod";

import { type ProviderKey, providers } from ".";

const log = aiLogger("teaching-materials");

export const getLLMGeneration = async <T>(
  document: {
    prompt: string;
    systemMessage: string;
    schema: ZodType<T>;
    jsonMode?: boolean;
  },
  provider: ProviderKey,
  modelId?: string,
) => {
  const model = providers[provider];

  if (!model) {
    throw new Error(`AI provider is not supported.`);
  }
  try {
    const validatedDocumentObject = await model.generateObject<T>({
      ...document,
      modelId,
    });

    return validatedDocumentObject;
  } catch (error) {
    log.error("Error in getLLMGeneration", error);
    if (error instanceof ZodError) {
      throw new Error(
        `Context schema validation failed: ${JSON.stringify(error.issues, null, 2)}`,
        { cause: error },
      );
    }
    throw new Error(`Failed to generate : ${String(error)}`, { cause: error });
  }
};
