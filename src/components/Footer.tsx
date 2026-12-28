import React from 'react';
import { ShieldCheck, Lock, MessageCircle, Phone } from 'lucide-react';
import {
  OFFICIAL_WEBSITE_HOST,
  ResolvedSupportContacts,
} from '../lib/finvoyageDomainHelpers';
import finvoyageLogo from '../assets/images/finvoyage_logo_1793988190637.jpg';

interface FooterProps {
  onToggleAdmin: () => void;
  isAdminView: boolean;
  supportContacts?: ResolvedSupportContacts;
}

export const Footer: React.FC<FooterProps> = ({ onToggleAdmin, isAdminView, supportContacts }) => {
  return (
    <footer className="bg-white border-t border-slate-200 py-12 text-xs text-slate-500">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-8 mb-8">
          {/* Brand */}
          <div className="md:col-span-2">
            <div className="flex items-center gap-2.5 mb-3">
              <img
                src={finvoyageLogo}
                alt="FINVOYAGE"
                className="w-7 h-7 rounded-lg"
              />
              <span className="font-extrabold text-slate-900 text-sm tracking-tight">FINVOYAGE</span>
            </div>
            <p className="text-slate-600 max-w-sm leading-relaxed mb-4">
              Official APK Update &amp; Download Distribution Portal for FINVOYAGE Android App.
              Target host: <code className="font-mono text-blue-600">{OFFICIAL_WEBSITE_HOST}</code>
            </p>
            <div className="flex items-center gap-2 text-slate-400">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <span>Package ID: <code className="font-mono text-slate-700">com.aistudio.finvoyage.bktix</code></span>
            </div>
          </div>

          {/* Quick Links */}
          <div>
            <h4 className="font-bold text-slate-900 mb-3 uppercase tracking-wider text-[11px]">Resources</h4>
            <ul className="space-y-2">
              <li>
                <a href="#overview" className="hover:text-blue-600 transition-colors">Download Latest APK</a>
              </li>
              <li>
                <a href="#whats-new" className="hover:text-blue-600 transition-colors">Release Notes</a>
              </li>
              <li>
                <a href="#installation" className="hover:text-blue-600 transition-colors">Android Install Guide</a>
              </li>
              <li>
                <a href="#history" className="hover:text-blue-600 transition-colors">Version Archive</a>
              </li>
              <li>
                <a href="#verify" className="hover:text-blue-600 transition-colors">Verify SHA-256 Checksum</a>
              </li>
              {supportContacts?.hasWhatsapp && (
                <li>
                  <a
                    href={supportContacts.whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-emerald-700 hover:text-emerald-800 font-semibold transition-colors"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>WhatsApp Support ({supportContacts.whatsappDisplay})</span>
                  </a>
                </li>
              )}
              {supportContacts?.hasHelpline && (
                <li>
                  <a
                    href={supportContacts.helplineTelUrl}
                    className="inline-flex items-center gap-1.5 text-slate-700 hover:text-blue-700 font-semibold transition-colors"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    <span>Helpline ({supportContacts.helplineDisplay})</span>
                  </a>
                </li>
              )}
            </ul>
          </div>

          {/* Security & Admin */}
          <div>
            <h4 className="font-bold text-slate-900 mb-3 uppercase tracking-wider text-[11px]">Portal Administration</h4>
            <p className="text-slate-500 mb-3 leading-relaxed">
              Authorized release managers can sign in to upload new APK binaries and manage deployment flags.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onToggleAdmin}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium transition-colors cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5 text-blue-600" />
                <span>{isAdminView ? 'Exit Admin Dashboard' : 'Open Admin Portal'}</span>
              </button>
              {supportContacts?.hasWhatsapp && (
                <a
                  href={supportContacts.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-medium transition-colors"
                >
                  <MessageCircle className="w-3.5 h-3.5 text-emerald-600" />
                  <span>WhatsApp Support</span>
                </a>
              )}
              {supportContacts?.hasHelpline && (
                <a
                  href={supportContacts.helplineTelUrl}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-medium transition-colors"
                >
                  <Phone className="w-3.5 h-3.5 text-blue-600" />
                  <span>Call Helpline</span>
                </a>
              )}
            </div>
          </div>
        </div>

        {/* Bottom Strip */}
        <div className="pt-8 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-4 text-slate-400">
          <p>© {new Date().getFullYear()} FINVOYAGE. All rights reserved. Direct Android Distribution.</p>
          <div className="flex items-center gap-4">
            <span>Non-Play Store Release</span>
            <span aria-hidden="true">·</span>
            <span>Zero Tracking Telemetry</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">v2.0.0 Stable</span>
          </div>
        </div>
      </div>
    </footer>
  );
};
