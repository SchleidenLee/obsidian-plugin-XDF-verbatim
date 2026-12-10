/**
 * 东方听记网关加签（xeasy Gateway / Apollo）。
 *
 * 算法严格对照技能包 references/xdf-tingji-skill/src/gateway-sign.js：
 *   1. paramMd5 = GET ? md5Hex(query 按 key 排序、`k=v` 用 & 拼接，不做 URL encode)
 *                       : md5Hex(body 原文字符串；无 body 用 "")
 *   2. data = paramMd5 + nonce + timestamp
 *   3. sign = Base64(HMAC-SHA1(appSecret, data))
 *   4. Header：appId / nonce / timestamp / sign
 *
 * 仅依赖 node:crypto（Obsidian 桌面端可用；插件 isDesktopOnly）。
 */
import { createHash, createHmac, randomUUID } from "node:crypto";

export interface SignHeaders {
	appId: string;
	nonce: string;
	timestamp: string;
	sign: string;
}

export interface SignInput {
	appId: string;
	appSecret: string;
	method: "GET" | "POST";
	/** GET 参与签名的 query（原值，不 encode） */
	query?: Record<string, string>;
	/** POST body 原文字符串；无 body 传 "" 或省略 */
	body?: string;
}

/** MD5 十六进制摘要 */
export function md5Hex(data: string): string {
	return createHash("md5").update(data, "utf8").digest("hex");
}

/** GET query 按 key 自然排序拼 `k=v&k=v`（不做 URL encode） */
function buildGetParamString(query: Record<string, string> | undefined): string {
	if (!query) return "";
	const keys = Object.keys(query).sort();
	return keys.map((key) => `${key}=${query[key]}`).join("&");
}

export function buildGatewaySignHeaders(input: SignInput): SignHeaders {
	if (!input.appId || !input.appSecret) {
		throw new Error("缺少 appId 或 appSecret");
	}

	const isGet = input.method.toUpperCase() === "GET";
	const paramSource = isGet ? buildGetParamString(input.query) : input.body ?? "";
	const paramMd5 = md5Hex(paramSource);
	const nonce = randomUUID();
	const timestamp = String(Date.now());
	const sign = createHmac("sha1", input.appSecret)
		.update(paramMd5 + nonce + timestamp, "utf8")
		.digest("base64");

	return { appId: input.appId, nonce, timestamp, sign };
}
