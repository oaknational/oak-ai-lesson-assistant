import { openai } from "@ai-sdk/openai";
import { type LanguageModel, Output, asSchema, generateText } from "ai";
import type { ZodType } from "zod";

export const DEFAULT_OPENAI_MODEL_ID = "gpt-4o";
export const UPDATED_OPENAI_MODEL_ID = "gpt-5.4-2026-03-05";

// AI SDK 4 defaulted to 0; later versions leave the provider's default of 1
const temperature = 0;

/**
 * Strict structured outputs can't express every schema, such as one with
 * optional fields. JSON mode instead puts the schema in the instructions and
 * leaves validation to the caller, as the AI SDK did before v5
 */
async function generateJsonModeObject({
  prompt,
  schema,
  systemMessage,
  model,
}: {
  prompt: string;
  schema: ZodType;
  systemMessage?: string;
  model: LanguageModel;
}) {
  const jsonSchema = await asSchema(schema).jsonSchema;
  const { output } = await generateText({
    prompt,
    output: Output.json(),
    model,
    temperature,
    instructions: [
      systemMessage,
      `JSON schema:\n${JSON.stringify(jsonSchema)}\nYou MUST answer with a JSON object that matches the JSON schema above.`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  });
  return output;
}

export const OpenAIProvider = {
  async generateObject<T>({
    prompt,
    schema,
    systemMessage,
    jsonMode = false,
    modelId = DEFAULT_OPENAI_MODEL_ID,
  }: {
    prompt: string;
    schema: ZodType<T>;
    systemMessage?: string;
    jsonMode?: boolean;
    modelId?: string;
  }): Promise<T> {
    const model = openai.chat(modelId);
    const output = jsonMode
      ? await generateJsonModeObject({ prompt, schema, systemMessage, model })
      : (
          await generateText({
            prompt,
            output: Output.object({ schema }),
            model,
            temperature,
            instructions: systemMessage,
          })
        ).output;

    const parsedObject = schema.safeParse(output);
    if (!parsedObject.success) {
      throw new Error(
        `Context schema validation failed: ${JSON.stringify(parsedObject.error.issues, null, 2)}`,
      );
    }
    return parsedObject.data;
  },
};
