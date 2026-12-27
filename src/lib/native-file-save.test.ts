import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bytesToBase64,
  createSerialQueue,
  downloadFilename,
  installFileSaveBridge,
  isDownloadAnchor,
  mimeTypeForFilename,
  type DownloadAnchor,
  type FileSaveOptions,
} from "./native-file-save.ts";

function decodeBase64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

function makeAnchor(href: string, filename: string): DownloadAnchor & { click?: () => void } {
  return {
    href,
    download: filename,
    hasAttribute: (name) => name === "download",
    getAttribute: (name) => (name === "download" ? filename : null),
  };
}

describe("mimeTypeForFilename", () => {
  it("infers wallet export types", () => {
    assert.equal(mimeTypeForFilename("backup.zip"), "application/zip");
    assert.equal(mimeTypeForFilename("tx.psbt"), "application/octet-stream");
    assert.equal(mimeTypeForFilename("wallet.json"), "application/json");
    assert.equal(mimeTypeForFilename("labels.jsonl"), "application/jsonl");
    assert.equal(mimeTypeForFilename("keys.txt"), "text/plain");
    assert.equal(mimeTypeForFilename("wallet.bsms"), "text/plain");
    assert.equal(mimeTypeForFilename("qr.png"), "image/png");
  });

  it("falls back to the blob type, then octet-stream", () => {
    assert.equal(mimeTypeForFilename("note", "text/plain;charset=utf-8"), "text/plain");
    assert.equal(mimeTypeForFilename("blob", "application/octet-stream"), "application/octet-stream");
    assert.equal(mimeTypeForFilename("blob"), "application/octet-stream");
  });
});

describe("bytesToBase64", () => {
  it("round-trips empty, short, and multi-chunk payloads", () => {
    assert.equal(bytesToBase64(new Uint8Array()), "");
    const small = new Uint8Array([0, 1, 2, 255]);
    assert.deepEqual(Array.from(decodeBase64(bytesToBase64(small))), [0, 1, 2, 255]);
    const big = new Uint8Array(20_000);
    for (let i = 0; i < big.length; i++) big[i] = i & 0xff;
    assert.deepEqual(Array.from(decodeBase64(bytesToBase64(big))), Array.from(big));
  });
});

describe("download anchors", () => {
  it("only intercepts blob and data URLs that carry download", () => {
    assert.equal(isDownloadAnchor(makeAnchor("blob:https://localhost/1", "a.psbt")), true);
    assert.equal(isDownloadAnchor(makeAnchor("data:image/png;base64,aaa", "qr.png")), true);
    assert.equal(isDownloadAnchor(makeAnchor("https://example.com/a.psbt", "a.psbt")), false);
    assert.equal(
      isDownloadAnchor({
        href: "blob:https://localhost/1",
        hasAttribute: () => false,
      }),
      false,
    );
    assert.equal(downloadFilename(makeAnchor("blob:x", "wallet.bsms")), "wallet.bsms");
    assert.equal(downloadFilename({ href: "blob:x" }), "download");
  });
});

describe("serial queue", () => {
  it("runs tasks one after another even when the first rejects", async () => {
    const enqueue = createSerialQueue();
    const order: number[] = [];
    const first = enqueue(async () => {
      order.push(1);
      await new Promise((r) => setTimeout(r, 20));
      throw new Error("cancelled");
    });
    const second = enqueue(async () => {
      order.push(2);
      return "ok";
    });
    await assert.rejects(first, /cancelled/);
    assert.equal(await second, "ok");
    assert.deepEqual(order, [1, 2]);
  });
});

describe("file save bridge", () => {
  it("saves blob bytes after an immediate revokeObjectURL", async () => {
    const saved: FileSaveOptions[] = [];
    const proto = {
      click(this: DownloadAnchor) {
        throw new Error("native click should not run for blob downloads");
      },
    };
    const urlApi = {
      createObjectURL: URL.createObjectURL.bind(URL),
      revokeObjectURL: URL.revokeObjectURL.bind(URL),
    };
    const origRevoke = urlApi.revokeObjectURL;
    let revoked = 0;
    urlApi.revokeObjectURL = (url: string) => {
      revoked += 1;
      origRevoke(url);
    };

    installFileSaveBridge({
      urlApi,
      anchorProto: proto,
      fetchBlob: async (href) => {
        const res = await fetch(href);
        return await res.blob();
      },
      saveFile: async (opts) => {
        saved.push(opts);
        return { saved: true };
      },
      revokeDelayMs: 5,
      schedule: (fn, ms) => setTimeout(fn, ms),
    });

    const payload = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff]);
    const href = urlApi.createObjectURL(new Blob([payload], { type: "application/octet-stream" }));
    const anchor = makeAnchor(href, "demo.psbt");
    proto.click.call(anchor);
    urlApi.revokeObjectURL(href);

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(saved.length, 1);
    assert.equal(saved[0]?.filename, "demo.psbt");
    assert.equal(saved[0]?.mimeType, "application/octet-stream");
    assert.deepEqual(Array.from(decodeBase64(saved[0]!.dataBase64)), Array.from(payload));
    assert.equal(revoked, 1);
  });

  it("reads a data URL download without a blob cache", async () => {
    const saved: FileSaveOptions[] = [];
    const proto = { click() {} };
    installFileSaveBridge({
      urlApi: {
        createObjectURL: URL.createObjectURL.bind(URL),
        revokeObjectURL: URL.revokeObjectURL.bind(URL),
      },
      anchorProto: proto,
      fetchBlob: async (href) => {
        const res = await fetch(href);
        return await res.blob();
      },
      saveFile: async (opts) => {
        saved.push(opts);
        return { saved: true };
      },
    });
    const png = "data:image/png;base64,iVBORw0KGgo=";
    proto.click.call(makeAnchor(png, "address.png"));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(saved.length, 1);
    assert.equal(saved[0]?.filename, "address.png");
    assert.equal(saved[0]?.mimeType, "image/png");
    assert.equal(saved[0]?.dataBase64, "iVBORw0KGgo=");
  });

  it("queues sequential export clicks so save dialogs do not overlap", async () => {
    const started: string[] = [];
    const finished: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const proto = { click() {} };
    const urlApi = {
      createObjectURL: URL.createObjectURL.bind(URL),
      revokeObjectURL: URL.revokeObjectURL.bind(URL),
    };
    installFileSaveBridge({
      urlApi,
      anchorProto: proto,
      fetchBlob: async (href) => await (await fetch(href)).blob(),
      saveFile: async (opts) => {
        started.push(opts.filename);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 25));
        inFlight -= 1;
        finished.push(opts.filename);
        return { saved: true };
      },
      revokeDelayMs: 5,
    });

    const names = ["wallet.keys.txt", "wallet.miniscript.txt", "wallet.bsms"];
    for (const name of names) {
      const href = urlApi.createObjectURL(new Blob([name], { type: "text/plain" }));
      proto.click.call(makeAnchor(href, name));
      urlApi.revokeObjectURL(href);
    }

    await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual(started, names);
    assert.deepEqual(finished, names);
    assert.equal(maxInFlight, 1);
  });

  it("leaves ordinary anchor clicks alone", () => {
    let clicked = 0;
    const proto = {
      click() {
        clicked += 1;
      },
    };
    installFileSaveBridge({
      urlApi: {
        createObjectURL: URL.createObjectURL.bind(URL),
        revokeObjectURL: URL.revokeObjectURL.bind(URL),
      },
      anchorProto: proto,
      fetchBlob: async () => new Blob(),
      saveFile: async () => ({ saved: true }),
    });
    proto.click.call({ href: "https://example.com", hasAttribute: () => false });
    assert.equal(clicked, 1);
  });
});
