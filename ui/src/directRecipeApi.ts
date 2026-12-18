import { apiFetch } from "./api";
import { directRecipeRunReceiptSchema, directRecipeRunStatusSchema } from "./contracts";

export type RecipeAutomationCredential = Readonly<{ keyId: string; key: CryptoKey }>;

const encoder = new TextEncoder();

export async function importRecipeAutomationCredential(file: File): Promise<RecipeAutomationCredential> {
  try {
    const { hmac_key_id: keyId, hmac_secret: secret } = JSON.parse(await file.text());
    if (typeof keyId !== "string" || !keyId || /[^!-~]/.test(keyId) || typeof secret !== "string" || !secret.trim()) {
      throw new Error();
    }
    const key = await crypto.subtle.importKey(
      "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
    );
    return { keyId, key };
  } catch {
    throw new Error("Choose a valid exported recipe automation credential.");
  }
}

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function signedRequest(
  credential: RecipeAutomationCredential,
  method: "POST" | "GET",
  path: string,
  body?: string,
  idempotencyKey?: string,
): Promise<RequestInit> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const bodyHash = hex(await crypto.subtle.digest("SHA-256", encoder.encode(body ?? "")));
  const fields = [timestamp, method, path, bodyHash, nonce];
  const headers: Record<string, string> = {
    "X-PoundCake-Internal-Key-ID": credential.keyId,
    "X-PoundCake-Timestamp": timestamp,
    "X-PoundCake-Nonce": nonce,
  };
  if (idempotencyKey !== undefined) {
    headers["Idempotency-Key"] = idempotencyKey;
    fields.push(`Idempotency-Key:${idempotencyKey}`);
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const signature = await crypto.subtle.sign("HMAC", credential.key, encoder.encode(fields.join("\n")));
  headers.Authorization = `HMAC ${credential.keyId}:${hex(signature)}`;
  return { method, headers, body };
}

export async function submitDirectRecipeRun(
  credential: RecipeAutomationCredential,
  recipeId: number,
  inputsJson: string,
  idempotencyKey: string,
) {
  let inputs: unknown;
  try {
    inputs = JSON.parse(inputsJson);
  } catch {
    throw new Error("Enter valid JSON for the recipe inputs.");
  }
  if (inputs === null || typeof inputs !== "object" || Array.isArray(inputs)) {
    throw new Error("Recipe inputs must be a JSON object.");
  }
  if (!idempotencyKey || idempotencyKey.length > 128 || /[^!-~]/.test(idempotencyKey)) {
    throw new Error("Use 1 to 128 printable ASCII characters without spaces for the idempotency key.");
  }
  const path = `/api/v1/recipes/${recipeId}/runs`;
  // Keep the original JSON so numbers reach the API without JavaScript rounding.
  const body = `{"inputs":${inputsJson}}`;
  const request = await signedRequest(credential, "POST", path, body, idempotencyKey);
  return apiFetch(path, directRecipeRunReceiptSchema, request, { useSession: false });
}

export async function getDirectRecipeRun(
  credential: RecipeAutomationCredential,
  recipeId: number,
  orderId: number,
) {
  const path = `/api/v1/recipes/${recipeId}/runs/${orderId}`;
  const request = await signedRequest(credential, "GET", path);
  return apiFetch(path, directRecipeRunStatusSchema, request, { useSession: false });
}
