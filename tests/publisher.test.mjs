import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { firstPublisherEmail } from '../lib/auth/publisher.ts';

test('first publisher requires shared credentials in a published app', async () => {
  process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = 'https://runtime.example.invalid/cloud/auth/first-publisher';
  process.env.NEANDER_PUBLISHED_RUNTIME_URL = 'https://runtime.example.invalid';
  for (const mode of [undefined, 'google-id-token', 'unknown']) {
    if (mode === undefined) delete process.env.NEANDER_AUTH_CREDENTIAL_MODE;
    else process.env.NEANDER_AUTH_CREDENTIAL_MODE = mode;
    await assert.rejects(firstPublisherEmail());
  }
  process.env.NEANDER_AUTH_CREDENTIAL_MODE = 'app-pass';
  process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = 'https://other.example.invalid/cloud/auth/first-publisher';
  await assert.rejects(firstPublisherEmail());
});

test('first publisher in Preview uses the mounted owner helper and requires its owner', async () => {
  delete process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  const root = await mkdtemp(join(tmpdir(), 'relay-preview-owner-'));
  try {
    const owner = join(root, 'owner.cjs');
    const nonowner = join(root, 'nonowner.cjs');
    await writeFile(owner, "module.exports.requestPreviewOwner = async () => 'owner@example.invalid';");
    await writeFile(nonowner, 'module.exports.requestPreviewOwner = async () => null;');
    process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER = owner;
    assert.equal(await firstPublisherEmail(), 'owner@example.invalid');
    process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER = nonowner;
    await assert.rejects(firstPublisherEmail(), { status: 403 });
  } finally {
    delete process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
    await rm(root, { recursive: true, force: true });
  }
});
