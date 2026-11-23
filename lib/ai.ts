import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createVertex } from "@ai-sdk/google-vertex";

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

/**
 * The Gemini model every AI route uses. Server-only: credentials are read
 * here and never leave the server.
 *
 * - Vertex AI with a service account when GOOGLE_GENAI_USE_VERTEXAI=true (or the
 *   GCP_* service-account vars are set) — GOOGLE_CLOUD_PROJECT,
 *   GOOGLE_CLOUD_LOCATION, GCP_CLIENT_EMAIL, GCP_PRIVATE_KEY.
 * - Otherwise a Gemini API key (GEMINI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY).
 */
export function geminiModel() {
  const modelId = clean(process.env.GEMINI_MODEL) || DEFAULT_MODEL;
  const clientEmail = clean(process.env.GCP_CLIENT_EMAIL);
  const privateKey = normalizePrivateKey(process.env.GCP_PRIVATE_KEY);
  const useVertex = clean(process.env.GOOGLE_GENAI_USE_VERTEXAI) === "true" || Boolean(clientEmail && privateKey);

  if (useVertex) {
    const project = clean(process.env.GOOGLE_CLOUD_PROJECT);
    if (!project || !clientEmail || !privateKey) {
      throw new Error(
        "Vertex AI is on but not fully set up — need GOOGLE_CLOUD_PROJECT, GCP_CLIENT_EMAIL and GCP_PRIVATE_KEY.",
      );
    }
    const vertex = createVertex({
      project,
      location: clean(process.env.GOOGLE_CLOUD_LOCATION) || "global",
      googleAuthOptions: { credentials: { client_email: clientEmail, private_key: privateKey } },
    });
    return vertex(modelId);
  }

  const apiKey =
    clean(process.env.GOOGLE_GENERATIVE_AI_API_KEY) ||
    clean(process.env.GEMINI_API_KEY) ||
    clean(process.env.GOOGLE_API_KEY);
  if (!apiKey) {
    throw new Error(
      "No AI credentials found. Set the Vertex service-account vars or GEMINI_API_KEY, then restart the server.",
    );
  }
  return createGoogleGenerativeAI({ apiKey })(modelId);
}
