import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createVertex } from "@ai-sdk/google-vertex";
import type { LanguageModel } from "ai";

const DEFAULT_MODEL = "gemini-3.5-flash";

/** Env values pasted from a dashboard often keep their quotes; PEM keys keep literal "\n". */
const clean = (v?: string) => v?.trim().replace(/^["'“”]+|["'“”]+$/g, "") || undefined;

/**
 * Rebuilds a private key however it was pasted: in quotes (straight or curly),
 * on one line with literal "\n", or wrapped by an editor — even with a break
 * landing inside a "\n". Only the base64 body is kept, re-wrapped at 64.
 */
export function normalizePrivateKey(raw?: string): string | undefined {
  let v = clean(raw);
  if (!v) return undefined;
  // Literal "\n" present means it was meant to be one line: real breaks are wrap artefacts.
  if (v.includes("\\n")) v = v.replace(/[\r\n]+/g, "").replace(/\\n/g, "\n");
  const m = /-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----/.exec(v);
  if (!m) return v;
  const body = m[2].replace(/[^A-Za-z0-9+/=]/g, "");
  const lines = body.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${m[1]}-----\n${lines.join("\n")}\n-----END ${m[1]}-----\n`;
}

type Candidate = { name: string; make: () => LanguageModel };

/**
 * Every configured way to reach Gemini, in the order to try them. Server-only:
 * credentials are read here and never leave the server.
 *
 * 1. Vertex AI with a service account, when GOOGLE_GENAI_USE_VERTEXAI=true or the
 *    GCP_* vars are set — GOOGLE_CLOUD_PROJECT, GOOGLE_CLOUD_LOCATION,
 *    GCP_CLIENT_EMAIL, GCP_PRIVATE_KEY.
 * 2. A Gemini API key (GEMINI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY).
 */
function candidates(): Candidate[] {
  const modelId = clean(process.env.GEMINI_MODEL) || DEFAULT_MODEL;
  const list: Candidate[] = [];

  const clientEmail = clean(process.env.GCP_CLIENT_EMAIL);
  const privateKey = normalizePrivateKey(process.env.GCP_PRIVATE_KEY);
  if (clean(process.env.GOOGLE_GENAI_USE_VERTEXAI) === "true" || (clientEmail && privateKey)) {
    list.push({
      name: "Vertex AI",
      make: () => {
        const project = clean(process.env.GOOGLE_CLOUD_PROJECT);
        if (!project || !clientEmail || !privateKey) {
          throw new Error("not fully set up — need GOOGLE_CLOUD_PROJECT, GCP_CLIENT_EMAIL and GCP_PRIVATE_KEY");
        }
        return createVertex({
          project,
          location: clean(process.env.GOOGLE_CLOUD_LOCATION) || "global",
          googleAuthOptions: { credentials: { client_email: clientEmail, private_key: privateKey } },
        })(modelId);
      },
    });
  }

  const apiKey =
    clean(process.env.GOOGLE_GENERATIVE_AI_API_KEY) ||
    clean(process.env.GEMINI_API_KEY) ||
    clean(process.env.GOOGLE_API_KEY);
  if (apiKey) list.push({ name: "Gemini API key", make: () => createGoogleGenerativeAI({ apiKey })(modelId) });

  return list;
}

/**
 * Runs an AI call on Vertex first and, if that fails, once more with the API
 * key. A fallback is logged on the server so a broken Vertex setup doesn't go
 * unnoticed while the API key quietly picks up the bill.
 */
export async function withGemini<T>(run: (model: LanguageModel) => Promise<T>): Promise<T> {
  const list = candidates();
  if (!list.length) {
    throw new Error("No AI credentials found. Set the Vertex service-account vars or GEMINI_API_KEY.");
  }
  const failures: string[] = [];
  for (const [i, c] of list.entries()) {
    try {
      return await run(c.make());
    } catch (err) {
      if ((err as Error)?.name === "AbortError") throw err;
      const message = (err as Error)?.message || String(err);
      failures.push(`${c.name}: ${message}`);
      const next = list[i + 1];
      if (next) console.warn(`[ai] ${c.name} failed (${message}) — falling back to ${next.name}`);
    }
  }
  throw new Error(failures.join(" · "));
}
