// 运行：node --test tests/note-body.test.ts
// 纯 markdown 正文处理，不依赖 Obsidian 运行时。
import test from "node:test";
import assert from "node:assert/strict";
import {
	extractTranscriptText,
	insertTranscriptLinkBelowPlayer,
	resolveTranscriptLinkLine,
	stripLeadingPlayerAndLinks,
} from "../src/util/note-body.ts";

const AUDIO = "2026-12-11 教研笔记.mp3";
const MD = "2026-12-11 教研笔记 逐字稿.md";
const PLAYER = `![[${AUDIO}]]`;
const LINK = `- [[${MD}|📝 转写逐字稿]]`;

test("逐字稿链接插在播放器行下方", () => {
	const body = `${PLAYER}\n\n# 教研笔记\n\n正文`;
	assert.equal(insertTranscriptLinkBelowPlayer(body, MD), `${PLAYER}\n\n${LINK}\n\n# 教研笔记\n\n正文`);
});

test("链接插入幂等：重复调用、手写无别名链接都不重复插", () => {
	const once = insertTranscriptLinkBelowPlayer(`${PLAYER}\n\n正文`, MD);
	assert.equal(insertTranscriptLinkBelowPlayer(once, MD), once);

	const manual = `${PLAYER}\n\n- [[${MD}]]\n\n正文`;
	assert.equal(insertTranscriptLinkBelowPlayer(manual, MD), manual);
});

test("正文没有播放器时链接置顶（不吞原正文）", () => {
	assert.equal(insertTranscriptLinkBelowPlayer("# 标题\n\n正文", MD), `${LINK}\n\n# 标题\n\n正文`);
});

test("整理输入剥离播放器与逐字稿链接（顺序无关的相邻行）", () => {
	const body = `${PLAYER}\n\n${LINK}\n\n# 教研笔记\n\n正文`;
	assert.equal(stripLeadingPlayerAndLinks(body), "# 教研笔记\n\n正文");

	const linkFirst = `${LINK}\n\n正文`;
	assert.equal(stripLeadingPlayerAndLinks(linkFirst), "正文");
});

test("普通正文与用户自写链接不被误剥", () => {
	const body = "# 标题\n\n- [[其他笔记.md|参考]]\n\n正文";
	assert.equal(stripLeadingPlayerAndLinks(body), body);
});

test("写入前保留正文已有逐字稿链接行", () => {
	const body = `${PLAYER}\n\n${LINK}\n\n旧正文`;
	assert.equal(resolveTranscriptLinkLine(body), LINK);
	assert.equal(resolveTranscriptLinkLine("# 标题\n\n正文"), "");
});

test("从逐字稿 md 回填正文：去掉标题行与首尾空白", () => {
	const md = "# 教研笔记\n\n**发言人1**  00:00\n\n第一段\n\n**发言人2**  00:12\n\n第二段\n";
	assert.equal(
		extractTranscriptText(md),
		"**发言人1**  00:00\n\n第一段\n\n**发言人2**  00:12\n\n第二段",
	);
	assert.equal(extractTranscriptText("\n\n# 只有标题\n"), "");
	assert.equal(extractTranscriptText("无标题正文\n"), "无标题正文");
});
