import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  inspectScreenshot,
  inspectZip,
  validateAuthorLink,
  validateCoverScreenshotIndex,
  validateGameVersions,
  validateTid,
} from "../src/validation.js";

async function main(): Promise<void> {
  const tempDir = await mkdtemp(join(tmpdir(), "tomod-validation-"));
  try {
    assert.equal(validateTid("0100abcd1234ef56"), "0100ABCD1234EF56");
    assert.throws(() => validateTid("not-a-tid"), /16 位十六进制/);

    assert.deepEqual(validateGameVersions("universal", undefined), []);
    assert.deepEqual(validateGameVersions("specific", ["1.0.0", "1.0.1"]), ["1.0.0", "1.0.1"]);
    assert.throws(() => validateGameVersions("specific", []), /至少需要一个/);
    assert.throws(() => validateGameVersions("specific", ["bad version"]), /只能包含/);

    assert.equal(validateAuthorLink("https://example.com/a"), "https://example.com/a");
    assert.equal(validateAuthorLink(""), null);
    assert.throws(() => validateAuthorLink("ftp://example.com"), /http\/https/);
    assert.equal(validateCoverScreenshotIndex(null, 2), null);
    assert.equal(validateCoverScreenshotIndex(1, 2), 1);
    assert.throws(() => validateCoverScreenshotIndex(2, 2), /超出范围/);

    const validDirectory = join(tempDir, "valid");
    await mkdir(join(validDirectory, "romfs"), { recursive: true });
    await writeFile(join(validDirectory, "romfs", "test.txt"), "hello");
    const validZip = join(tempDir, "valid.zip");
    execFileSync("zip", ["-q", "-r", validZip, "romfs"], { cwd: validDirectory });
    const zipInfo = await inspectZip(validZip);
    assert.ok(zipInfo.entryCount >= 1);
    assert.ok(zipInfo.sizeBytes > 0);

    const invalidDirectory = join(tempDir, "invalid");
    await mkdir(invalidDirectory, { recursive: true });
    await writeFile(join(invalidDirectory, "readme.txt"), "not a mod");
    const invalidZip = join(tempDir, "invalid.zip");
    execFileSync("zip", ["-q", "-r", invalidZip, "readme.txt"], { cwd: invalidDirectory });
    await assert.rejects(() => inspectZip(invalidZip), /必须包含 romfs\/exefs/);

    const pngPath = join(tempDir, "shot.png");
    await writeFile(
      pngPath,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lHkAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    const screenshot = await inspectScreenshot(pngPath);
    assert.equal(screenshot.format, "png");

    const badImage = join(tempDir, "bad.png");
    await writeFile(badImage, Buffer.from("not an image"));
    await assert.rejects(() => inspectScreenshot(badImage), /不是 JPEG\/PNG\/WebP/);

    console.log("validation tests passed");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
