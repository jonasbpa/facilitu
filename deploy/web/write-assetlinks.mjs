import { mkdirSync, writeFileSync } from 'node:fs';

const packageName = process.env.ANDROID_PACKAGE?.trim();
const certificateHashes = process.env.ANDROID_CERT_SHA256?.trim();

if (packageName || certificateHashes) {
  if (!packageName || !/^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+$/.test(packageName)) {
    throw new Error('ANDROID_PACKAGE must be a valid Android application ID');
  }

  const fingerprints = certificateHashes?.split(',').map((value) => value.trim().toUpperCase());
  if (
    !fingerprints?.every((fingerprint) => /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(fingerprint))
  ) {
    throw new Error('ANDROID_CERT_SHA256 must contain colon-separated SHA-256 fingerprints');
  }

  const links = [
    {
      relation: [
        'delegate_permission/common.handle_all_urls',
        'delegate_permission/common.get_login_creds',
      ],
      target: {
        namespace: 'android_app',
        package_name: packageName,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];
  const output = new URL('../../apps/web/dist/.well-known/', import.meta.url);
  mkdirSync(output, { recursive: true });
  writeFileSync(new URL('assetlinks.json', output), `${JSON.stringify(links, null, 2)}\n`);
}
