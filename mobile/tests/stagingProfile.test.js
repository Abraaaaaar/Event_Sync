import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const config = name => JSON.parse(readFileSync(new URL('../' + name, import.meta.url), 'utf8'));

test('staging APK uses the registered Android package and staging Google audience', () => {
  const { staging } = config('eas.json').build;
  assert.equal(config('app.json').expo.android.package, 'com.eventsync.app');
  assert.equal(staging.distribution, 'internal');
  assert.equal(staging.environment, 'preview');
  assert.equal(staging.developmentClient, false);
  assert.equal(staging.android.buildType, 'apk');
  assert.deepEqual(staging.env, {
    EXPO_PUBLIC_API_URL: 'https://eventsync-staging.onrender.com',
    EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: '715218719034-0pglto4jfdqmfgki7fkgn5ebrc5cn7bn.apps.googleusercontent.com',
  });
});
