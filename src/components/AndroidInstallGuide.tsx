import React, { useState } from 'react';
import {
  Download,
  ShieldAlert,
  FolderOpen,
  CheckCircle,
  HelpCircle,
  ChevronDown,
  Info,
  ExternalLink,
  MessageCircle,
  Phone,
} from 'lucide-react';
import {
  OFFICIAL_WEBSITE_HOST,
  ResolvedSupportContacts,
} from '../lib/finvoyageDomainHelpers';

interface AndroidInstallGuideProps {
  supportContacts?: ResolvedSupportContacts;
}

export const AndroidInstallGuide: React.FC<AndroidInstallGuideProps> = ({ supportContacts }) => {
  const [openFaq, setOpenFaq] = useState<number | null>(null);

  const steps = [
    {
      number: '01',
      title: 'Download the FINVOYAGE APK',
      description:
        'Tap the "Download APK" button on this portal. If Chrome displays the warning "File might be harmful", tap "Download anyway". This is a standard Android prompt for files downloaded directly outside the Play Store.',
      icon: Download,
      tip: 'The APK file will be saved to your device’s "Downloads" folder.',
    },
    {
      number: '02',
      title: 'Enable "Install Unknown Apps"',
      description:
        'When you open the downloaded file, Android may ask for permission to install apps from Chrome or your browser. Tap "Settings" in the dialog, then toggle on "Allow from this source".',
      icon: ShieldAlert,
      tip: 'You only need to allow this once for your browser.',
    },
    {
      number: '03',
      title: 'Tap "Install" to Complete Setup',
      description:
        'Return to the installation prompt and tap "Install". Android Package Installer will unpack and verify the APK, preserving all your existing FINVOYAGE data and settings.',
      icon: FolderOpen,
      tip: 'Do not close your browser until installation is confirmed.',
    },
    {
      number: '04',
      title: 'Launch FINVOYAGE & Voyage',
      description:
        'Once complete, tap "Open" to launch FINVOYAGE. Sign in with your existing credentials to access your wallets, transactions, and financial journey.',
      icon: CheckCircle,
      tip: 'All your past transactions and bookings remain 100% intact.',
    },
  ];

  const faqs = [
    {
      q: 'Why does Android say "File might be harmful"?',
      a: `Android displays this standard caution dialog for any APK file downloaded directly through a web browser rather than Google Play. Because FINVOYAGE distributes this official build directly on ${OFFICIAL_WEBSITE_HOST}, you can safely proceed by tapping "Download anyway". You can also verify the SHA-256 checksum below.`,
    },
    {
      q: 'Will updating the APK delete my existing FINVOYAGE data?',
      a: 'No. As long as you install the update over the existing FINVOYAGE app, Android will preserve all your local accounts, settings, offline records, and credentials.',
    },
    {
      q: 'What are the minimum Android requirements?',
      a: 'FINVOYAGE requires Android 8.0 (Oreo / API level 26) or higher. It supports both ARM64-v8a and ARMv7 modern mobile processors.',
    },
    {
      q: 'How do I know this APK is genuine and untampered?',
      a: 'Every official build published on this portal is cryptographically hashed with SHA-256. Use our Checksum Integrity tool below to test your downloaded .apk file against our published hash.',
    },
  ];

  return (
    <section id="installation" className="py-16 bg-slate-50 border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Section Header */}
        <div className="text-center max-w-3xl mx-auto mb-12">
          <span className="text-xs font-semibold text-blue-600 uppercase tracking-wider">
            Step-by-Step Instructions
          </span>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-2 text-balance">
            How to Install FINVOYAGE APK on Android
          </h2>
          <p className="mt-3 text-sm sm:text-base text-slate-600">
            Because this application is distributed directly from our official portal, manual installation approval is required by Android. Follow these four quick steps.
          </p>
        </div>

        {/* 4 Steps Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-12">
          {steps.map(step => {
            const Icon = step.icon;
            return (
              <div
                key={step.number}
                className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <span className="text-xs font-extrabold font-mono text-blue-600 tracking-wider">
                      STEP {step.number}
                    </span>
                    <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
                      <Icon className="w-5 h-5" />
                    </div>
                  </div>
                  <h3 className="text-base font-bold text-slate-900 mb-2">{step.title}</h3>
                  <p className="text-xs text-slate-600 leading-relaxed mb-4">{step.description}</p>
                </div>
                <div className="pt-3 border-t border-slate-100 flex items-start gap-1.5 text-[11px] text-slate-500">
                  <Info className="w-3.5 h-3.5 text-blue-500 shrink-0 mt-0.5" />
                  <span>{step.tip}</span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Sideload Trust Box */}
        <div className="bg-blue-50/70 border border-blue-200/80 rounded-2xl p-6 mb-12 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
              <Info className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-slate-900">Important Note on Automatic Installation</h4>
              <p className="text-xs text-slate-600 mt-0.5 max-w-3xl">
                Android's security architecture mandates that you explicitly confirm installation for any APK downloaded outside Google Play. The app will never install silently without your consent.
              </p>
            </div>
          </div>
          <a
            href="https://support.google.com/android/answer/7659518"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:text-blue-900 whitespace-nowrap self-end sm:self-auto cursor-pointer"
          >
            <span>Android Sideload Docs</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>

        {/* Frequently Asked Questions */}
        <div className="max-w-3xl mx-auto">
          <h3 className="text-lg font-bold text-slate-900 mb-4 text-center">Frequently Asked Questions</h3>
          <div className="space-y-3">
            {faqs.map((faq, index) => {
              const isOpen = openFaq === index;
              return (
                <div
                  key={index}
                  className="bg-white border border-slate-200 rounded-xl overflow-hidden transition-all"
                >
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : index)}
                    className="w-full px-5 py-4 flex items-center justify-between text-left text-sm font-semibold text-slate-900 hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    <span>{faq.q}</span>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-5 pb-4 text-xs sm:text-sm text-slate-600 leading-relaxed border-t border-slate-100 pt-3">
                      {faq.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {supportContacts?.hasAnySupport && (
            <div className="mt-8 bg-emerald-50 border border-emerald-200 rounded-2xl p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                  {supportContacts.hasWhatsapp ? (
                    <MessageCircle className="w-5 h-5" />
                  ) : (
                    <Phone className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <h4 className="text-sm font-bold text-slate-900">Help &amp; Support</h4>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Need help with installation, bookings, deposits, or your account?
                    {supportContacts.hasWhatsapp && (
                      <> WhatsApp: <span className="font-mono font-semibold text-slate-800">{supportContacts.whatsappDisplay}</span></>
                    )}
                    {supportContacts.hasWhatsapp && supportContacts.hasHelpline && ' · '}
                    {supportContacts.hasHelpline && (
                      <> Helpline: <span className="font-mono font-semibold text-slate-800">{supportContacts.helplineDisplay}</span></>
                    )}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {supportContacts.hasWhatsapp && (
                  <a
                    href={supportContacts.whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <MessageCircle className="w-4 h-4" />
                    <span>Chat on WhatsApp</span>
                  </a>
                )}
                {supportContacts.hasHelpline && (
                  <a
                    href={supportContacts.helplineTelUrl}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-slate-800 bg-white border border-emerald-300 hover:bg-emerald-100 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Phone className="w-4 h-4 text-emerald-700" />
                    <span>Call Helpline</span>
                  </a>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
