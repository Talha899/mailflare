import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-file-bucket-test-"));
const data = mkdtempSync(join(tmpdir(), "mailflare-bucket-"));
after(() => {
	rmSync(directory, { recursive: true, force: true });
	rmSync(data, { recursive: true, force: true });
});
await build({ entryPoints: [join(root, "server/runtime/file-bucket.ts")], outfile: join(directory, "fb.mjs"), bundle: true, format: "esm", platform: "node", tsconfig: join(root, "tsconfig.json"), logLevel: "silent" });
const { FileBucket } = await import(pathToFileURL(join(directory, "fb.mjs")).href);

test("list returns only the prefix, sorted, in pages, with metadata", async () => {
	const bucket = new FileBucket(data);
	for (const key of ["inbound/3.eml", "inbound/1.eml", "inbound/2.eml", "attachments/a.bin", "inbound-other/x.eml"]) {
		await bucket.put(key, new TextEncoder().encode(key), { customMetadata: { to: `to-${key}` } });
	}
	const first = await bucket.list({ prefix: "inbound/", limit: 2 });
	assert.deepEqual(first.objects.map((object) => object.key), ["inbound/1.eml", "inbound/2.eml"]);
	assert.equal(first.truncated, true);
	assert.equal(first.objects[0].customMetadata.to, "to-inbound/1.eml");
	const second = await bucket.list({ prefix: "inbound/", limit: 2, cursor: first.cursor });
	assert.deepEqual(second.objects.map((object) => object.key), ["inbound/3.eml"]);
	assert.equal(second.truncated, false);
	const all = await bucket.list();
	assert.equal(all.objects.length, 5);
	assert.equal(all.objects.some((object) => object.key.endsWith(".meta.json")), false);
	const partial = await bucket.list({ prefix: "inbound" });
	assert.equal(partial.objects.length, 4, "a prefix without a slash still matches across directories");
	assert.deepEqual((await bucket.list({ prefix: "missing/" })).objects, []);
});
