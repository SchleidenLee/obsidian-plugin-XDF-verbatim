/**
 * 东方听记客户端宿主适配器：把 Obsidian 的 requestUrl 注入 src/tingji/ 模块。
 *
 * tingji 模块本身零 Obsidian 依赖（可整目录拷贝）；Obsidian 相关实现只留在本文件。
 * requestUrl 响应带 arrayBuffer 字段，音频二进制可直接交给 vault.createBinary。
 */
import { requestUrl } from "obsidian";
import { TingjiClient } from "../tingji";
import type {
	TingjiBinaryAdapter,
	TingjiHttpAdapter,
	TingjiHttpBinaryResponse,
	TingjiSettings,
} from "../tingji";

const jsonAdapter: TingjiHttpAdapter = async (req) => {
	const response = await requestUrl({
		url: req.url,
		method: req.method,
		headers: req.headers,
		body: req.body,
		throw: false,
	});
	return { status: response.status, text: response.text };
};

const binaryAdapter: TingjiBinaryAdapter = async (req) => {
	const response = await requestUrl({
		url: req.url,
		method: req.method,
		headers: req.headers,
		body: req.body,
		throw: false,
	});
	const contentType = headerValue(response.headers, "content-type");
	if (response.status >= 200 && response.status < 300 && !contentType.includes("application/json")) {
		return { status: response.status, contentType, buffer: response.arrayBuffer };
	}
	return { status: response.status, contentType, buffer: null, json: parseJsonOrText(response.text) };
};

/** 创建听记客户端（宿主在 main.ts 内按当前设置调用） */
export function createTingjiClient(settings: TingjiSettings): TingjiClient {
	return new TingjiClient({ settings, http: jsonAdapter, httpBinary: binaryAdapter });
}

/** 读响应头大小写不敏感 */
function headerValue(headers: Record<string, string>, name: string): string {
	const lower = name.toLowerCase();
	for (const [key, value] of Object.entries(headers ?? {})) {
		if (key.toLowerCase() === lower) return value ?? "";
	}
	return "";
}

function parseJsonOrText(text: string): unknown {
	if (!text?.trim()) return null;
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return { raw: text };
	}
}
