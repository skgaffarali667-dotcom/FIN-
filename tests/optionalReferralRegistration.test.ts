import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateAndBuildMemberAuthPayload } from '../src/lib/finvoyageDomainHelpers';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

test('Case A: Signup succeeds without referral code and without email (no fake defaults)', () => {
  const payload = validateAndBuildMemberAuthPayload({
    mode: 'signup',
    fullName: 'Ravi Kumar',
    mobile: '+91 98765-43210',
    password: 'StrongPassword#1',
  });

  assert.deepEqual(payload, {
    mode: 'signup',
    mobile: '9876543210',
    password: 'StrongPassword#1',
    full_name: 'Ravi Kumar',
  });
  assert.equal('referral_code' in payload, false);
  assert.equal('email' in payload, false);
});

test('Case B: Signup includes normalized referral_code when provided', () => {
  const payload = validateAndBuildMemberAuthPayload({
    mode: 'signup',
    fullName: 'Priya Singh',
    mobile: '9876543211',
    password: 'StrongPassword#2',
    referralCode: '  fv100001  ',
  });

  assert.equal(payload.referral_code, 'FV100001');
  assert.equal('email' in payload, false);
});

test('Case D: Signup accepts optional email without referral code and rejects malformed email', () => {
  const ok = validateAndBuildMemberAuthPayload({
    mode: 'signup',
    fullName: 'Amit Patel',
    mobile: '9876543212',
    password: 'StrongPassword#3',
    email: '  Amit.Patel@Example.COM  ',
    referralCode: '   ',
  });

  assert.equal(ok.email, 'amit.patel@example.com');
  assert.equal('referral_code' in ok, false);

  assert.throws(
    () =>
      validateAndBuildMemberAuthPayload({
        mode: 'signup',
        fullName: 'Amit Patel',
        mobile: '9876543212',
        password: 'StrongPassword#3',
        email: 'not-an-email',
      }),
    /valid email address/i
  );
});

test('Validation guards: required full_name, 10-digit mobile, and 6–128 char password', () => {
  assert.throws(
    () =>
      validateAndBuildMemberAuthPayload({
        mode: 'signup',
        fullName: 'A',
        mobile: '9876543210',
        password: 'StrongPassword#1',
      }),
    /Full name/i
  );
  assert.throws(
    () =>
      validateAndBuildMemberAuthPayload({
        mode: 'signup',
        fullName: 'Ravi Kumar',
        mobile: '12345',
        password: 'StrongPassword#1',
      }),
    /10-digit mobile/i
  );
  assert.throws(
    () =>
      validateAndBuildMemberAuthPayload({
        mode: 'signup',
        fullName: 'Ravi Kumar',
        mobile: '9876543210',
        password: '123',
      }),
    /at least 6 characters/i
  );
  assert.throws(
    () =>
      validateAndBuildMemberAuthPayload({
        mode: 'signup',
        fullName: 'Ravi Kumar',
        mobile: '9876543210',
        password: 'x'.repeat(129),
      }),
    /128 characters/i
  );
});

test('Website modal & service remove mandatory referral enforcement and never call resolve_reference', () => {
  const modalSrc = readProjectFile('src/components/UserReferralDashboardModal.tsx');
  const serviceSrc = readProjectFile('src/lib/finvoyageService.ts');
  const bridgeSrc = readProjectFile('supabase/functions/mobile-auth-bridge/index.ts');

  assert.doesNotMatch(modalSrc, /Register with Referral/i);
  assert.doesNotMatch(modalSrc, /Mandatory: enter an active member/i);
  assert.match(modalSrc, /Create Account/);
  assert.match(modalSrc, /Email Address[\s\S]*\(Optional\)/);
  assert.match(modalSrc, /Sponsor Referral Number[\s\S]*\(Optional\)/);
  // Referral input must not have a `required` attribute
  const refInputBlock = modalSrc.slice(
    modalSrc.indexOf('value={referralCode}') - 160,
    modalSrc.indexOf('value={referralCode}') + 120
  );
  assert.doesNotMatch(refInputBlock, /\brequired\b/);

  const stripComments = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

  assert.doesNotMatch(serviceSrc, /mandatory for registration/i);
  assert.doesNotMatch(stripComments(serviceSrc), /resolve_reference/);
  assert.doesNotMatch(stripComments(bridgeSrc), /resolve_reference/);
  assert.doesNotMatch(stripComments(bridgeSrc), /FV-VIP-ADMIN/);
  assert.doesNotMatch(stripComments(modalSrc), /FV-VIP-ADMIN/);
  assert.doesNotMatch(stripComments(serviceSrc), /FV-VIP-ADMIN/);
});
