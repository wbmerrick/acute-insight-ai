/**
 * Claude through Amazon Bedrock — the AWS path, covered by the AWS BAA.
 *
 * On when AI_PROVIDER=bedrock and both model ids are set:
 *   BEDROCK_CHAT_MODEL     e.g. the Haiku inference-profile id from the Bedrock console
 *   BEDROCK_SUMMARY_MODEL  e.g. the Sonnet inference-profile id
 *   AWS_REGION             set by Lambda itself
 * Credentials come from the Lambda's IAM role — there is no API key.
 *
 * The SDK is loaded lazily and marked external in both bundles: Lambda's Node
 * runtime ships it, and the Vercel bundle never reaches this code.
 */
export interface BedrockMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface BedrockCall {
  model: string;
  system: string;
  messages: BedrockMessage[];
  maxTokens: number;
}

export function bedrockConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AI_PROVIDER === 'bedrock' && !!env.BEDROCK_CHAT_MODEL?.trim() && !!env.BEDROCK_SUMMARY_MODEL?.trim();
}

export function bedrockModels(env: NodeJS.ProcessEnv = process.env): { chat: string; summary: string } {
  return { chat: (env.BEDROCK_CHAT_MODEL ?? '').trim(), summary: (env.BEDROCK_SUMMARY_MODEL ?? '').trim() };
}

/** The request body Bedrock's Anthropic models take (Messages API shape + bedrock version tag). */
export function bedrockBody(c: BedrockCall): string {
  return JSON.stringify({ anthropic_version: 'bedrock-2023-05-31', system: c.system, messages: c.messages, max_tokens: c.maxTokens });
}

/** Text out of a Messages API response body. */
export function textOf(json: unknown): string {
  const content = (json as { content?: Array<{ type: string; text?: string }> } | null)?.content ?? [];
  return content.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
}

/** The text delta in one streamed event, if it carries one. */
export function deltaOf(evt: unknown): string {
  const e = evt as { type?: string; delta?: { type?: string; text?: string } } | null;
  return e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text ? e.delta.text : '';
}

type RuntimeModule = typeof import('@aws-sdk/client-bedrock-runtime');
let mod: RuntimeModule | null = null;
let client: InstanceType<RuntimeModule['BedrockRuntimeClient']> | null = null;

async function runtime() {
  if (!mod) mod = await import('@aws-sdk/client-bedrock-runtime');
  if (!client) client = new mod.BedrockRuntimeClient({ maxAttempts: 2 });
  return { mod, client };
}

export async function bedrockInvoke(c: BedrockCall, timeoutMs = 25_000): Promise<string> {
  const { mod: m, client: cl } = await runtime();
  const res = await cl.send(
    new m.InvokeModelCommand({ modelId: c.model, contentType: 'application/json', accept: 'application/json', body: bedrockBody(c) }),
    { abortSignal: AbortSignal.timeout(timeoutMs) },
  );
  const text = textOf(JSON.parse(new TextDecoder().decode(res.body)));
  if (!text.trim()) throw new Error('Bedrock returned empty content');
  return text;
}

export async function bedrockStream(c: BedrockCall, onDelta: (chunk: string) => void, timeoutMs = 30_000): Promise<string> {
  const { mod: m, client: cl } = await runtime();
  const res = await cl.send(
    new m.InvokeModelWithResponseStreamCommand({ modelId: c.model, contentType: 'application/json', accept: 'application/json', body: bedrockBody(c) }),
    { abortSignal: AbortSignal.timeout(timeoutMs) },
  );
  let full = '';
  const decoder = new TextDecoder();
  for await (const part of res.body ?? []) {
    const bytes = part.chunk?.bytes;
    if (!bytes) continue;
    try {
      const d = deltaOf(JSON.parse(decoder.decode(bytes)));
      if (d) {
        full += d;
        onDelta(d);
      }
    } catch {
      /* non-JSON keep-alive */
    }
  }
  if (!full.trim()) throw new Error('Bedrock stream returned empty content');
  return full;
}
