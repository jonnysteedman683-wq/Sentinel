import { GoogleGenAI } from "@google/genai";
import { CircuitBreaker } from "./resilience.js";
import { tracer } from "./telemetry.js";
import { SpanStatusCode } from "@opentelemetry/api";
import { SystemHealthCollector } from "./system-health-collector.js";
import { dbShim as db, FieldValue } from "./firestore-shim.js";
import Groq from "groq-sdk";
import { activeUserIds } from "./session-state.js";

const DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen";
const DEFAULT_GEMINI_LITE_MODEL = "gemini-3.1-flash-lite";
const DEFAULT_EMBED_MODEL = "gemini-embedding-2";

const DEPRECATED_OR_LEGACY_MODEL_PREFIXES = [
  "gemini-1.0",
  "gemini-1.5",
  "gemini-2.0",
  "gemini-2.5",
  "gemini-3.5",
  "gemini-pro",
  "gemini-3.1-pro",
];

export function normalizeGeminiModel(model?: string, _modelType?: string): string {
  if (!model || typeof model !== "string") {
    return DEFAULT_GEMINI_MODEL;
  }
  const lower = model.toLowerCase();
  if (lower.includes("flash-8b") || lower.includes("lite")) {
    return DEFAULT_GEMINI_LITE_MODEL;
  }
  if (DEPRECATED_OR_LEGACY_MODEL_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return DEFAULT_GEMINI_MODEL;
  }
  return model;
}

function sanitizeGeminiGenerateParams(params: any, resolvedModel: string) {
  const { modelType: _modelType, traceId: _traceId, ...rest } = params || {};
  const cleanParams: any = {
    ...rest,
    model: resolvedModel,
  };

  if (cleanParams.config && typeof cleanParams.config === "object") {
    const isGemini4 = resolvedModel.startsWith("gemini-4-");
    if (isGemini4) {
      const {
        temperature: _t,
        topP: _tp,
        topK: _tk,
        candidateCount: _cc,
        thinkingBudget: _tb,
        ...validConfig
      } = cleanParams.config;
      cleanParams.config = Object.keys(validConfig).length > 0 ? validConfig : undefined;
    }
  }

  return cleanParams;
}

function isAuthOrKeyError(err: any): boolean {
  const msg = String(err?.message || err || "");
  const status = err?.status || err?.code;
  return (
    status === 401 ||
    status === 403 ||
    msg.includes('"code":401') ||
    msg.includes('"code":403') ||
    msg.includes("API key not valid") ||
    msg.includes("API_KEY_INVALID") ||
    msg.includes("ACCESS_TOKEN_TYPE_UNSUPPORTED") ||
    msg.includes("UNAUTHENTICATED") ||
    msg.includes("PERMISSION_DENIED")
  );
}

export function schemaToInstruction(schema: any): string {
  if (!schema) return "";
  let text = "You MUST format your output as a valid JSON object matching this schema:\n```json\n{\n";
  if (schema.properties) {
    const props = Object.entries(schema.properties);
    props.forEach(([key, prop]: [string, any], idx) => {
      if (prop.type === "object" || prop.properties) {
        text += `  "${key}": {\n`;
        if (prop.properties) {
          const subProps = Object.entries(prop.properties);
          subProps.forEach(([subKey]: [string, any], subIdx) => {
            text += `    "${subKey}": "string"${subIdx < subProps.length - 1 ? "," : ""}\n`;
          });
        }
        text += `  }${idx < props.length - 1 ? "," : ""}\n`;
      } else if (prop.type === "array" || prop.items) {
        text += `  "${key}": ["string"]${idx < props.length - 1 ? "," : ""}\n`;
      } else {
        text += `  "${key}": "string"${idx < props.length - 1 ? "," : ""}\n`;
      }
    });
  }
  text += "}\n```\nReturn ONLY the raw JSON block without markdown formatting or other wrapper text outside of the json block.";
  return text;
}

export function generateLocalEmbedding(text: string): number[] {
  const words = text.toLowerCase().match(/\b\w+\b/g) || [];
  const vector = new Array(128).fill(0);
  for (const word of words) {
    let hash = 0;
    for (let i = 0; i < word.length; i++) {
      hash = (hash << 5) - hash + word.charCodeAt(i);
      hash |= 0;
    }
    const index = Math.abs(hash) % 128;
    vector[index] += 1;
  }
  const magnitude = Math.sqrt(vector.reduce((sum, val) => sum + val * val, 0));
  if (magnitude > 0) {
    for (let i = 0; i < vector.length; i++) {
      vector[i] /= magnitude;
    }
  }
  return vector;
}

async function logLlmCallToFirestore(provider: string, model: string, success: boolean, durationMs: number, err: any = null, traceId: string | null = null) {
  if (!db) return;
  try {
    await db.collection("llm_requests").add({
      timestamp: FieldValue.serverTimestamp(),
      provider,
      model,
      success,
      durationMs,
      traceId,
      errorMessage: err ? err.message : null
    });
  } catch (logErr: any) {
    if (logErr.message?.includes('PERMISSION_DENIED') || logErr.message?.includes('NOT_FOUND') || logErr.code === 7 || logErr.code === 5) {
      console.warn("[AI Service] Firestore API not ready or disabled. LLM logging disabled.");
    } else {
      console.error("[AI Service] Failed to log LLM call to Firestore:", logErr.message);
    }
  }
}

export class FallbackGenAI {
  public geminiBreaker = new CircuitBreaker();
  private rejectedGeminiKey: string | null = null;
  private cachedGroqModel: string | null = null;

  private canAttemptGemini(): boolean {
    const key = process.env.GEMINI_API_KEY;
    if (!key || key.trim() === "" || key.startsWith("AQ.")) return false;
    if (this.rejectedGeminiKey && this.rejectedGeminiKey === key) return false;
    return true;
  }

  models = {
    generateContent: async (params: any) => {
      const startTime = Date.now();
      const modelType = params?.modelType || 'fast';
      const model = normalizeGeminiModel(params?.model, modelType);
      const traceId = params?.traceId || null;

      if (this.canAttemptGemini()) {
        let attempts = 0;
        const maxAttempts = 2;
        while (attempts < maxAttempts) {
          try {
            const googleAi = new GoogleGenAI({
              apiKey: process.env.GEMINI_API_KEY,
              httpOptions: {
                headers: {
                  'User-Agent': 'aistudio-build',
                }
              }
            });

            const span = tracer.startSpan('Gemini generateContent');
            span.setAttribute('model', model);

            try {
              const cleanParams = sanitizeGeminiGenerateParams(params, model);
              const res = await this.geminiBreaker.call(() => googleAi.models.generateContent(cleanParams));
              span.setStatus({ code: SpanStatusCode.OK });
              span.end();

              const duration = Date.now() - startTime;
              SystemHealthCollector.recordGeminiLatency(duration);
              await logLlmCallToFirestore("google", model, true, duration, null, traceId);
              return res;
            } catch (err: any) {
              span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
              span.recordException(err);
              span.end();
              throw err;
            }
          } catch (e: any) {
            attempts++;
            if (isAuthOrKeyError(e)) {
              this.rejectedGeminiKey = process.env.GEMINI_API_KEY || null;
              console.warn(`[FallbackGenAI][${traceId || 'no-trace'}] GEMINI_API_KEY rejected by Google GenAI (${model}). Falling back; configure a valid key in Settings > Secrets.`);
              await logLlmCallToFirestore("google", model, false, Date.now() - startTime, e, traceId);
              break;
            }
            console.warn(`[FallbackGenAI][${traceId || 'no-trace'}] Google GenAI call with ${model} failed (attempt ${attempts}):`, e.message);
            if (attempts >= maxAttempts) {
              await logLlmCallToFirestore("google", model, false, Date.now() - startTime, e, traceId);
              break;
            }
            await new Promise(resolve => setTimeout(resolve, 1000 * attempts));
          }
        }
      }

      // Build messages for fallback providers
      let messages: any[] = [];
      const chatMessages: any[] = [];
      if (params?.contents) {
        const contentsArray = Array.isArray(params.contents) ? params.contents : [params.contents];
        for (const item of contentsArray) {
          let role = item?.role === "model" ? "assistant" : "user";
          let content = "";
          if (item?.parts) {
            content = item.parts.map((p: any) => p.text || "").join("\n");
          } else if (typeof item === "string") {
            content = item;
            role = "user";
          }
          chatMessages.push({ role, content });
        }
      }

      chatMessages.forEach(msg => {
        if (msg.content && msg.content.length > 3000) {
          msg.content = msg.content.slice(0, 3000) + "\n[Content truncated to fit system limits]";
        }
      });

      let prunedChatMessages = chatMessages;
      if (chatMessages.length > 6) {
        prunedChatMessages = chatMessages.slice(-6);
      }

      if (params?.config?.systemInstruction) {
        let systemText = "";
        if (typeof params.config.systemInstruction === "string") {
          systemText = params.config.systemInstruction;
        } else if (params.config.systemInstruction.parts) {
          systemText = params.config.systemInstruction.parts.map((p: any) => p.text || "").join("\n");
        }
        if (systemText.length > 3000) {
          systemText = systemText.slice(0, 3000) + "\n[System instruction context truncated]";
        }
        messages.push({ role: "system", content: systemText });
      }

      messages = messages.concat(prunedChatMessages);

      if (params?.config?.responseSchema) {
        const schemaText = schemaToInstruction(params.config.responseSchema);
        messages.push({ role: "system", content: schemaText });
      }

      let maxTokens = params?.config?.maxOutputTokens || 1024;
      if (maxTokens > 2048) maxTokens = 2048;

      if (process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim() !== "") {
        try {
          const start = Date.now();
          const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
          const groqMessages = [...messages];
          if (params?.config?.responseMimeType === "application/json") {
            const hasJsonWord = groqMessages.some(m => typeof m.content === "string" && m.content.toLowerCase().includes("json"));
            if (!hasJsonWord) {
              groqMessages.push({ role: "system", content: "You MUST format your output as a valid JSON object." });
            }
          }

          let groqModels = this.cachedGroqModel
            ? [this.cachedGroqModel]
            : ["llama-3.3-70b-versatile", "openai/gpt-oss-20b", "qwen/qwen3-32b", "llama3-70b-8192"];

          if (!this.cachedGroqModel) {
            try {
              const listed = await groq.models.list();
              const availableIds = (listed?.data || [])
                .map((m: any) => m.id)
                .filter((id: string) => id && !id.includes("whisper") && !id.includes("guard") && !id.includes("tts"));
              if (availableIds.length > 0) {
                groqModels = [
                  ...groqModels.filter(m => availableIds.includes(m)),
                  ...availableIds.filter((id: string) => !groqModels.includes(id)).slice(0, 3)
                ];
              }
            } catch {
              // Ignore model listing failure and try candidate list directly
            }
          }

          for (const groqModel of groqModels) {
            try {
              const chatCompletion = await groq.chat.completions.create({
                messages: groqMessages,
                model: groqModel,
                max_tokens: maxTokens,
                response_format: params?.config?.responseMimeType === "application/json" ? { type: "json_object" } : undefined
              });
              this.cachedGroqModel = groqModel;
              const content = chatCompletion.choices[0]?.message?.content || "";
              await logLlmCallToFirestore("groq", chatCompletion.model, true, Date.now() - start, null, traceId);
              return {
                text: content,
                candidates: [{ content: { parts: [{ text: content }] } }]
              };
            } catch (candidateErr: any) {
              if (candidateErr?.status === 404 || candidateErr?.message?.includes("model_not_found")) {
                if (this.cachedGroqModel === groqModel) this.cachedGroqModel = null;
                continue;
              }
              throw candidateErr;
            }
          }
        } catch (e: any) {
          await logLlmCallToFirestore("groq", this.cachedGroqModel || "llama-3.3-70b-versatile", false, 0, e, traceId);
          console.warn(`[FallbackGenAI] Groq fallback unavailable:`, e.message);
        }
      }

      if (process.env.OPENROUTER_API_KEY && process.env.OPENROUTER_API_KEY.trim() !== "" && !process.env.OPENROUTER_API_KEY.includes("your_")) {
        try {
          const openRouterModels = [
            "openrouter/free",
            "meta-llama/llama-3.3-70b-instruct:free",
            "google/gemma-3-27b-it:free",
            "mistralai/mistral-small-3.1-24b-instruct:free"
          ];

          let lastError: any = null;
          for (const openRouterModel of openRouterModels) {
            try {
              const start = Date.now();
              let response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
                method: "POST",
                headers: {
                  "Authorization": `Bearer ${process.env.OPENROUTER_API_KEY}`,
                  "Content-Type": "application/json"
                },
                body: JSON.stringify({
                  model: openRouterModel,
                  messages,
                  max_tokens: maxTokens
                }),
              });

              if (!response.ok) {
                const errText = await response.text();
                if (response.status === 402 && errText.includes("max_tokens")) {
                  let affordableTokens = 150;
                  const match = errText.match(/can only afford (\d+)/);
                  if (match && match[1]) affordableTokens = Math.max(50, parseInt(match[1], 10) - 10);

                  response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
                    method: "POST",
                    headers: {
                      "Authorization": `Bearer ${process.env.OPENROUTER_API_KEY}`,
                      "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                      model: openRouterModel,
                      messages,
                      max_tokens: affordableTokens
                    }),
                  });
                }
                if (!response.ok) {
                  lastError = new Error(`OpenRouter HTTP ${response.status}`);
                  continue;
                }
              }

              const data = await response.json();
              await logLlmCallToFirestore("openrouter", openRouterModel, true, Date.now() - start, null, traceId);
              const content = data.choices?.[0]?.message?.content || "";
              return {
                text: content,
                candidates: [{ content: { parts: [{ text: content }] } }]
              };
            } catch (err: any) {
              lastError = err;
            }
          }
          if (lastError) throw lastError;
        } catch (openRouterErr: any) {
          console.warn("[FallbackGenAI] OpenRouter fallback unavailable, returning local fallback:", openRouterErr.message);
        }
      }

      // Guaranteed Local Fallback Response
      let defaultErrorText = "Cognitive pathways restricted. System remains functional in local mode.";
      if (params?.config?.responseMimeType === "application/json") {
        const contentsStr = typeof params.contents === "string" ? params.contents : JSON.stringify(params.contents || "");
        const promptLower = contentsStr.toLowerCase();
        if (promptLower.includes("array") || promptLower.includes("list") || promptLower.includes("strictly a valid json array") || promptLower.includes("list of objects")) {
          defaultErrorText = JSON.stringify([
            {
              text: "Cognitive pathways restricted. System remains functional in local mode.",
              tags: ["system", "offline"],
              sentiment: 0.0
            }
          ]);
        } else {
          defaultErrorText = JSON.stringify({
            text: "Cognitive pathways restricted. System remains functional in local mode.",
            selfAnalysis: "System operating in local degraded mode.",
            cognitiveLog: {
              draft: "Local fallback enabled",
              recollection: "System database/API limits reached",
              reflection: "Operating in local sandbox mode",
              reintegration: "Neural pathways active",
              reiterated: "Neural bridge active. Balanced logic."
            },
            extractedMemory: null,
            extractedTags: ["system"],
            suggestedShortcuts: []
          });
        }
      }
      return {
        text: defaultErrorText,
        candidates: [{ content: { parts: [{ text: defaultErrorText }] } }]
      };
    },

    embedContent: async (params: any) => {
      if (this.canAttemptGemini()) {
        try {
          const googleAi = new GoogleGenAI({
            apiKey: process.env.GEMINI_API_KEY,
            httpOptions: {
              headers: {
                'User-Agent': 'aistudio-build',
              }
            }
          });
          const embedModel = params?.model === "text-embedding-004" || !params?.model
            ? DEFAULT_EMBED_MODEL
            : params.model;
          return await this.geminiBreaker.call(() =>
            googleAi.models.embedContent({ ...params, model: embedModel })
          );
        } catch (e: any) {
          if (isAuthOrKeyError(e)) {
            this.rejectedGeminiKey = process.env.GEMINI_API_KEY || null;
            console.warn("[FallbackGenAI] GEMINI_API_KEY rejected for embedContent; using local embeddings.");
          } else {
            console.warn("[FallbackGenAI] Google GenAI embedContent failed, using local embeddings:", e?.message || e);
          }
        }
      }
      const text = typeof params?.contents === "string" ? params.contents : JSON.stringify(params?.contents ?? "");
      return { embeddings: [{ values: generateLocalEmbedding(text) }] };
    }
  };
}

let aiClient: any = null;
export function getAi() {
  if (!aiClient) {
    aiClient = new FallbackGenAI();
    aiClient.geminiBreaker.onStateChange = (state: string, status: any) => {
      console.log(`[Resilience] Circuit Breaker transitioned to ${state}`);
      for (const uid of activeUserIds) {
        if (uid && uid !== "anonymous") {
          db.collection('users').doc(uid).collection('circuitBreakers').doc('gemini')
            .set(status)
            .catch((err: any) => console.error(`[Resilience] Failed to write breaker status for user ${uid}:`, err.message));
        }
      }
    };
  }
  return aiClient;
}

export const callGeminiGenerate = (contents: string, model: string = DEFAULT_GEMINI_MODEL) =>
  getAi().models.generateContent({ contents: [{ role: "user", parts: [{ text: contents }] }], model });
export const callGeminiEmbed = (params: any) => getAi().models.embedContent(params);
