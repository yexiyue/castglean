import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import {
  AlibabaCloud,
  Anthropic,
  DeepSeek,
  Gemini,
  Kimi,
  Magpie,
  OpenAI,
  OpenRouter,
  SiliconCloud,
  Zhipu,
} from "@lobehub/icons";
import type { ComponentType } from "react";
import type { LlmProtocol } from "@/lib/bindings";

export const protocolEndpoints: Record<LlmProtocol, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com",
};

export type LlmProviderPreset = {
  id: string;
  Logo: ComponentType<{
    size: number;
    className?: string;
    "aria-hidden": true;
  }>;
  name: string | MessageDescriptor;
  group: "api" | "coding" | "local";
  aliases?: string;
  protocol: LlmProtocol;
  endpoint: string;
  keyUrl?: string;
  candidateModelIds?: readonly string[];
};

export function matchesPreset(
  preset: LlmProviderPreset | null | undefined,
  protocol: LlmProtocol,
  endpoint: string,
): preset is LlmProviderPreset {
  return (
    !!preset &&
    protocol === preset.protocol &&
    endpoint.replace(/\/$/, "") === preset.endpoint.replace(/\/$/, "")
  );
}

export const llmProviderPresets: readonly LlmProviderPreset[] = [
  {
    id: "deepseek",
    Logo: DeepSeek.Color,
    name: "DeepSeek",
    aliases: "深度求索",
    group: "api",
    protocol: "openai",
    endpoint: "https://api.deepseek.com",
    keyUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "moonshot-cn",
    Logo: Kimi,
    name: msg({
      message: "Kimi 开放平台（中国）",
      comment: "月之暗面按量 API 的中国区连接预设",
    }),
    aliases: "Moonshot 月之暗面",
    group: "api",
    protocol: "openai",
    endpoint: "https://api.moonshot.cn/v1",
    keyUrl: "https://platform.kimi.com/console/api-keys",
  },
  {
    id: "moonshot-global",
    Logo: Kimi,
    name: msg({
      message: "Kimi 开放平台（国际）",
      comment: "月之暗面按量 API 的国际区连接预设",
    }),
    aliases: "Moonshot 月之暗面 global international",
    group: "api",
    protocol: "openai",
    endpoint: "https://api.moonshot.ai/v1",
    keyUrl: "https://platform.kimi.ai/console/api-keys",
  },
  {
    id: "zhipu",
    Logo: Zhipu.Color,
    name: msg({
      message: "智谱开放平台",
      comment: "智谱 GLM 按量 API 的连接预设",
    }),
    aliases: "Zhipu GLM BigModel",
    group: "api",
    protocol: "openai",
    endpoint: "https://open.bigmodel.cn/api/paas/v4",
    keyUrl: "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
  },
  {
    id: "bailian",
    Logo: AlibabaCloud.Color,
    name: msg({
      message: "阿里云百炼（中国）",
      comment: "阿里云百炼按量 API 的中国区连接预设",
    }),
    aliases: "Bailian Alibaba Cloud Model Studio DashScope Qwen 通义千问",
    group: "api",
    protocol: "openai",
    endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    keyUrl: "https://help.aliyun.com/zh/model-studio/get-api-key",
  },
  {
    id: "siliconflow",
    Logo: SiliconCloud.Color,
    name: msg({
      message: "硅基流动",
      comment: "SiliconFlow 中国区按量 API 的连接预设",
    }),
    aliases: "SiliconFlow SiliconCloud",
    group: "api",
    protocol: "openai",
    endpoint: "https://api.siliconflow.cn/v1",
    keyUrl: "https://cloud.siliconflow.cn/account/ak",
  },
  {
    id: "openrouter",
    Logo: OpenRouter,
    name: "OpenRouter",
    group: "api",
    protocol: "openai",
    endpoint: "https://openrouter.ai/api/v1",
    keyUrl: "https://openrouter.ai/settings/keys",
  },
  {
    id: "openai",
    Logo: OpenAI,
    name: "OpenAI",
    aliases: "ChatGPT",
    group: "api",
    protocol: "openai",
    endpoint: protocolEndpoints.openai,
    keyUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "anthropic",
    Logo: Anthropic,
    name: "Anthropic",
    aliases: "Claude",
    group: "api",
    protocol: "anthropic",
    endpoint: protocolEndpoints.anthropic,
    keyUrl: "https://platform.claude.com/settings/keys",
  },
  {
    id: "gemini",
    Logo: Gemini.Color,
    name: "Google Gemini",
    aliases: "Google AI Studio 谷歌",
    group: "api",
    protocol: "gemini",
    endpoint: protocolEndpoints.gemini,
    keyUrl: "https://aistudio.google.com/app/apikey",
  },
  {
    id: "kimi-code-cn",
    Logo: Kimi,
    name: msg({
      message: "Kimi Code（中国）",
      comment: "Kimi Code 中国区订阅连接预设",
    }),
    aliases: "Moonshot 月之暗面 Coding Plan",
    group: "coding",
    protocol: "openai",
    endpoint: "https://api.kimi.com/coding/v1",
    keyUrl: "https://www.kimi.com/code/console",
    candidateModelIds: ["kimi-for-coding", "k3.1-pro"],
  },
  {
    id: "kimi-code-global",
    Logo: Kimi,
    name: msg({
      message: "Kimi Code（国际）",
      comment: "Kimi Code 国际区订阅连接预设",
    }),
    aliases: "Moonshot 月之暗面 Coding Plan global international",
    group: "coding",
    protocol: "openai",
    endpoint: "https://api.kimi.ai/coding/v1",
    keyUrl: "https://www.kimi.com/code/console",
    candidateModelIds: ["kimi-for-coding", "k3.1-pro"],
  },
  {
    id: "glm-coding",
    Logo: Zhipu.Color,
    name: "GLM Coding Plan",
    aliases: "智谱 Zhipu BigModel",
    group: "coding",
    protocol: "openai",
    endpoint: "https://open.bigmodel.cn/api/coding/paas/v4",
    keyUrl:
      "https://docs.bigmodel.cn/cn/coding-plan/extension/coding-tool-helper",
  },
  {
    id: "bailian-coding",
    Logo: AlibabaCloud.Color,
    name: msg({
      message: "百炼 Coding Plan（中国）",
      comment: "阿里云百炼中国区编程套餐连接预设",
    }),
    aliases: "阿里云 Bailian Alibaba Cloud Qwen DashScope",
    group: "coding",
    protocol: "openai",
    endpoint: "https://coding.dashscope.aliyuncs.com/v1",
    keyUrl: "https://help.aliyun.com/zh/model-studio/coding-plan",
    candidateModelIds: ["qwen3.7-plus", "glm-5", "kimi-k2.5"],
  },
  {
    id: "magpie",
    Logo: Magpie,
    name: msg({
      message: "本机 Magpie",
      comment: "本机运行的 Magpie 模型网关连接预设",
    }),
    aliases: "magpie localhost 127.0.0.1 本地 local gateway",
    group: "local",
    protocol: "openai",
    endpoint: "http://127.0.0.1:3425/v1",
  },
];
