import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_CLEAN_APP_SETTINGS,
  buildWhatsappSupportUrl,
  normalizeHelplineNumber,
  normalizeWhatsappNumber,
  resolveSupportContacts,
  validateAppSettingsInput,
} from '../src/lib/finvoyageDomainHelpers.ts';

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('Case A: Save valid WhatsApp number and generate safe wa.me link', () => {
  const saved = validateAppSettingsInput(
    DEFAULT_CLEAN_APP_SETTINGS,
    { support_whatsapp: '+91 98765 43210' },
    1
  );
  assert.equal(saved.support_whatsapp, '+91 98765 43210');
  assert.equal(saved.support_phone, '');

  const resolved = resolveSupportContacts({
    support_whatsapp: saved.support_whatsapp,
    support_phone: saved.support_phone,
  });
  assert.equal(resolved.hasWhatsapp, true);
  assert.equal(resolved.hasHelpline, false);
  assert.equal(resolved.hasAnySupport, true);
  assert.equal(resolved.whatsappDigits, '919876543210');
  assert.equal(
    resolved.whatsappUrl,
    'https://wa.me/919876543210?text=Hello%20FINVOYAGE%20Support%2C%20I%20need%20help%20with%20my%20account.'
  );
  assert.equal(resolved.helplineTelUrl, '');
});

test('Case B: Change WhatsApp and Helpline numbers independently and normalize safely', () => {
  assert.equal(normalizeWhatsappNumber('9876543210'), '919876543210');
  assert.equal(normalizeWhatsappNumber('09876543210'), '919876543210');
  assert.equal(normalizeWhatsappNumber('0014155550100'), '14155550100');
  assert.equal(normalizeWhatsappNumber('+44 20 7946 0958'), '442079460958');
  assert.equal(normalizeWhatsappNumber('abc12345'), '');
  assert.equal(normalizeWhatsappNumber('1234'), '');
  assert.equal(buildWhatsappSupportUrl(''), '');

  const helpline = normalizeHelplineNumber('+91 80000 12345');
  assert.equal(helpline.display, '+91 80000 12345');
  assert.equal(helpline.telHref, 'tel:+918000012345');

  const updated = resolveSupportContacts({
    support_whatsapp: '9123456789',
    support_phone: '1800-123-4567',
  });
  assert.equal(updated.whatsappDigits, '919123456789');
  assert.equal(updated.hasWhatsapp, true);
  assert.equal(updated.hasHelpline, true);
  assert.equal(updated.helplineTelUrl, 'tel:18001234567');
});

test('Case C & D: Clear WhatsApp only and clear BOTH numbers without validation errors', () => {
  const withBoth = {
    ...DEFAULT_CLEAN_APP_SETTINGS,
    seat_price: 750,
    min_deposit: 200,
    support_whatsapp: '+91 98765 43210',
    support_phone: '+91 80000 12345',
  };

  // Case C: clear WhatsApp only, keep Helpline & all other settings untouched
  const clearedWhatsapp = validateAppSettingsInput(withBoth, { support_whatsapp: '' }, 1);
  assert.equal(clearedWhatsapp.support_whatsapp, '');
  assert.equal(clearedWhatsapp.support_phone, '+91 80000 12345');
  assert.equal(clearedWhatsapp.seat_price, 750);
  assert.equal(clearedWhatsapp.min_deposit, 200);

  const resolvedC = resolveSupportContacts(clearedWhatsapp);
  assert.equal(resolvedC.hasWhatsapp, false);
  assert.equal(resolvedC.whatsappUrl, '');
  assert.equal(resolvedC.hasHelpline, true);
  assert.equal(resolvedC.hasAnySupport, true);

  // Case D: clear BOTH numbers
  const clearedBoth = validateAppSettingsInput(
    withBoth,
    { support_whatsapp: '   ', support_phone: '' },
    1
  );
  assert.equal(clearedBoth.support_whatsapp, '');
  assert.equal(clearedBoth.support_phone, '');
  assert.equal(clearedBoth.seat_price, 750);
  assert.equal(clearedBoth.min_deposit, 200);

  const resolvedD = resolveSupportContacts(clearedBoth);
  assert.equal(resolvedD.hasWhatsapp, false);
  assert.equal(resolvedD.hasHelpline, false);
  assert.equal(resolvedD.hasAnySupport, false);
  assert.equal(resolvedD.whatsappUrl, '');
  assert.equal(resolvedD.helplineTelUrl, '');
});

test('Case E: Zero hardcoded support numbers remain and UI hides empty sections cleanly', () => {
  const files = [
    'src/lib/finvoyageDomainHelpers.ts',
    'src/lib/supportContactsService.ts',
    'src/hooks/useSupportContacts.ts',
    'src/components/Navbar.tsx',
    'src/components/Footer.tsx',
    'src/components/AndroidInstallGuide.tsx',
    'src/components/admin/sections/HelpDeskSection.tsx',
    'src/components/admin/sections/AppSettingsSection.tsx',
  ];

  for (const file of files) {
    const src = readProjectFile(file);
    assert.doesNotMatch(src, /7439784235/, `${file} must not hardcode old support number`);
  }

  const installGuide = readProjectFile('src/components/AndroidInstallGuide.tsx');
  assert.match(installGuide, /supportContacts\?\.hasAnySupport/);
  assert.match(installGuide, /supportContacts\.hasWhatsapp/);
  assert.match(installGuide, /supportContacts\.hasHelpline/);

  const navbar = readProjectFile('src/components/Navbar.tsx');
  assert.match(navbar, /supportContacts\?\.hasWhatsapp/);
  assert.match(navbar, /supportContacts\?\.hasHelpline/);

  const footer = readProjectFile('src/components/Footer.tsx');
  assert.match(footer, /supportContacts\?\.hasWhatsapp/);
  assert.match(footer, /supportContacts\?\.hasHelpline/);
});

test('Case F: Super Admin isolation, targeted updates, Realtime hook, and non-destructive SQL migration', () => {
  const serviceSrc = readProjectFile('src/lib/supportContactsService.ts');
  const serviceCodeOnly = serviceSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.match(serviceCodeOnly, /requireSuperAdmin\(\)/);
  assert.match(serviceCodeOnly, /saveSupportContactsOnly/);
  assert.match(serviceCodeOnly, /update_support_contacts/);
  assert.match(serviceCodeOnly, /from\('app_settings'\)/);
  assert.doesNotMatch(
    serviceCodeOnly,
    /seat_price|draw_date|min_deposit|max_deposit|min_withdrawal|referral_bonus|is_maintenance_mode/
  );

  const settingsUi = readProjectFile('src/components/admin/sections/AppSettingsSection.tsx');
  assert.match(settingsUi, /setSupportPhone\(data\.support_phone \|\| ''\)/);
  assert.match(settingsUi, /Save Support Contacts/);
  assert.match(settingsUi, /disabled=\{!isSuperAdmin/);

  const adminDash = readProjectFile('src/components/admin/AdminDashboard.tsx');
  assert.match(adminDash, /<AppSettingsSection isSuperAdmin=\{isSuperAdmin\} \/>/);

  const hookSrc = readProjectFile('src/hooks/useSupportContacts.ts');
  assert.match(hookSrc, /table:\s*'app_settings'/);
  assert.match(hookSrc, /SUPPORT_CONTACTS_UPDATED_EVENT/);

  const sql = readProjectFile('supabase/migrations/20261228_17_dynamic_support_contact_settings.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.app_settings/);
  assert.match(sql, /ALTER TABLE public\.app_settings ADD COLUMN IF NOT EXISTS support_whatsapp/);
  assert.match(sql, /ALTER TABLE public\.app_settings ADD COLUMN IF NOT EXISTS support_phone/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.get_support_contacts\(\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.update_support_contacts\(/);
  assert.match(sql, /public\.is_super_admin\(\)/);
  assert.match(sql, /ON CONFLICT \(id\) DO NOTHING/);
  assert.doesNotMatch(sql, /DROP\s+TABLE|TRUNCATE\s+TABLE/i);
});
