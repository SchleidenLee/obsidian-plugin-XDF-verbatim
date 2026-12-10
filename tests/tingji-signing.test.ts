// 运行：node --test tests/tingji-signing.test.ts
// 签名算法对照 references/xdf-tingji-skill/src/gateway-sign.js；仅依赖 node:crypto。
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { buildGatewaySignHeaders, md5Hex } from "../src/tingji/signing.ts";

function expectedSign(secret: string, paramMd5: string, nonce: string, timestamp: string): string {
	return createHmac("sha1", secret).update(paramMd5 + nonce + timestamp, "utf8").digest("base64");
}

test("md5Hex 标准向量", () => {
	assert.equal(md5Hex("abc"), "900150983cd24fb0d6963f7d28e17f72");
	assert.equal(md5Hex(""), "d41d8cd98f00b204e9800998ecf8427e");
});

test("POST：paramMd5 = md5(body)，sign = Base64(HMAC-SHA1(secret, paramMd5+nonce+timestamp))", () => {
	const body = JSON.stringify({ fileId: "F123" });
	const headers = buildGatewaySignHeaders({
		appId: "note_tingji",
		appSecret: "secret",
		method: "POST",
		body,
	});

	assert.equal(headers.appId, "note_tingji");
	assert.match(headers.nonce, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
	assert.match(headers.timestamp, /^\d{13}$/);
	assert.equal(headers.sign, expectedSign("secret", md5Hex(body), headers.nonce, headers.timestamp));
});

test("POST：无 body 按空串计算 md5", () => {
	const headers = buildGatewaySignHeaders({
		appId: "a",
		appSecret: "secret",
		method: "POST",
	});
	assert.equal(headers.sign, expectedSign("secret", md5Hex(""), headers.nonce, headers.timestamp));
});

test("GET：query 按 key 排序拼接，且不做 URL 编码", () => {
	const query = { fileId: "F 1", appId: "x" };
	const headers = buildGatewaySignHeaders({
		appId: "a",
		appSecret: "secret",
		method: "GET",
		query,
	});
	const paramString = "appId=x&fileId=F 1";
	assert.equal(headers.sign, expectedSign("secret", md5Hex(paramString), headers.nonce, headers.timestamp));
});

test("GET：空 query 按空串计算", () => {
	const headers = buildGatewaySignHeaders({
		appId: "a",
		appSecret: "secret",
		method: "GET",
		query: {},
	});
	assert.equal(headers.sign, expectedSign("secret", md5Hex(""), headers.nonce, headers.timestamp));
});

test("缺少 appId / appSecret 抛错", () => {
	assert.throws(() =>
		buildGatewaySignHeaders({ appId: "", appSecret: "s", method: "GET" }),
	);
});
