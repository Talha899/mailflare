import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-search-exclusion-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({ entryPoints: [join(root, "src/lib/search/query-utils.ts")], outfile: join(directory, "q.mjs"), bundle: true, format: "esm", platform: "node", tsconfig: join(root, "tsconfig.json"), logLevel: "silent" });
const { buildFtsQuery, parseSearchQuery } = await import(pathToFileURL(join(directory, "q.mjs")).href);

const db = new DatabaseSync(":memory:");
db.exec("CREATE VIRTUAL TABLE messages_fts USING fts5(subject, body, from_addr, to_addr, cc_addr)");
const insert = db.prepare("INSERT INTO messages_fts (rowid, subject, body, from_addr, to_addr, cc_addr) VALUES (?, ?, ?, ?, ?, ?)");
insert.run(1, "Weekly newsletter", "news", "news@example.com", "me@example.com", "");
insert.run(2, "Invoice 42", "please pay", "billing@example.com", "me@example.com", "");
insert.run(3, "Lunch?", "tomorrow", "friend@example.com", "me@example.com", "");

function search(raw) {
	const { match, exclude } = buildFtsQuery(parseSearchQuery(raw, "UTC"));
	let rows = db.prepare("SELECT rowid FROM messages_fts").all().map((row) => row.rowid);
	if (match) {
		const hits = new Set(db.prepare("SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?").all(match).map((row) => row.rowid));
		rows = rows.filter((id) => hits.has(id));
	}
	if (exclude) {
		const hits = new Set(db.prepare("SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?").all(exclude).map((row) => row.rowid));
		rows = rows.filter((id) => !hits.has(id));
	}
	return rows.sort();
}

test("a search of exclusions only returns everything else", () => {
	assert.deepEqual(search("-newsletter"), [2, 3]);
	assert.deepEqual(search("-newsletter -invoice"), [3]);
});

test("positive terms and mixed searches still work", () => {
	assert.deepEqual(search("invoice"), [2]);
	assert.deepEqual(search("example -invoice"), [1, 3]);
});
