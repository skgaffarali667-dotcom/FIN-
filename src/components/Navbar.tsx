import React from 'react';
import { Download, ShieldCheck, ArrowUpRight, MessageCircle, Phone, Gift } from 'lucide-react';
import { AppRelease } from '../types/release';
import { OFFICIAL_WEBSITE_HOST, ResolvedSupportContacts } from '../lib/finvoyageDomainHelpers';
import finvoyageLogo from '../assets/images/finvoyage_logo_1793988190637.jpg';

interface NavbarProps {
  latestRelease: AppRelease | null;
  onDownloadClick: () => void;
  isAdminView: boolean;
  onToggleAdmin: () => void;
  onOpenMemberPortal?: () => void;
  supportContacts?: ResolvedSupportContacts;
}

export const Navbar: React.FC<NavbarProps> = ({
  latestRelease,
  onDownloadClick,
  isAdminView,
  onToggleAdmin,
  onOpenMemberPortal,
  supportContacts,
}) => {
  return (
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-18 flex items-center justify-between gap-8">
        {/* Zone 1: Brand Wordmark */}
        <div className="flex items-center gap-3 shrink-0">
          <a
            href="/"
            onClick={(e) => {
              if (isAdminView) {
                e.preventDefault();
                onToggleAdmin();
              }
            }}
            className="flex items-center gap-3 group"
          >
            <img
              src={finvoyageLogo}
              alt="FINVOYAGE Logo"
              referrerPolicy="no-referrer"
              className="w-10 h-10 rounded-xl shadow-sm object-cover group-hover:scale-105 transition-transform"
            />
            <div className="flex flex-col">
              <span className="text-xl font-bold tracking-tight text-slate-900 leading-none">
                FINVOYAGE
              </span>
              <span className="text-xs font-mono text-blue-600 font-medium tracking-wide">
                {OFFICIAL_WEBSITE_HOST}
              </span>
            </div>
          </a>
        </div>

        {/* Zone 2: Navigation Links */}
        {!isAdminView ? (
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a href="#overview" className="hover:text-blue-600 transition-colors whitespace-nowrap shrink-0">
              Overview
            </a>
            <a href="#live-market" className="hover:text-blue-600 transition-colors whitespace-nowrap shrink-0 font-semibold text-slate-800">
              Live Market
            </a>
            <a href="#whats-new" className="hover:text-blue-600 transition-colors whitespace-nowrap shrink-0">
              What's New
            </a>
            <a href="#installation" className="hover:text-blue-600 transition-colors whitespace-nowrap shrink-0">
              Install Guide
            </a>
            <a href="#history" className="hover:text-blue-600 transition-colors whitespace-nowrap shrink-0">
              Version History
            </a>
            <a href="#verify" className="hover:text-blue-600 transition-colors whitespace-nowrap shrink-0">
              Verify Checksum
            </a>
            {supportContacts?.hasWhatsapp && (
              <a
                href={supportContacts.whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-emerald-700 hover:text-emerald-800 font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                <MessageCircle className="w-4 h-4" />
                <span>WhatsApp Support</span>
              </a>
            )}
            {supportContacts?.hasHelpline && (
              <a
                href={supportContacts.helplineTelUrl}
                className="inline-flex items-center gap-1.5 text-slate-700 hover:text-blue-600 font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                <Phone className="w-4 h-4" />
                <span>Helpline</span>
              </a>
            )}
            {onOpenMemberPortal && (
              <button
                type="button"
                onClick={onOpenMemberPortal}
                className="inline-flex items-center gap-1.5 text-blue-700 hover:text-blue-800 font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Gift className="w-4 h-4" />
                <span>Referral Portal</span>
              </button>
            )}
          </nav>
        ) : (
          <div className="hidden md:flex items-center gap-2 text-sm text-slate-500">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span className="font-semibold text-slate-800">Administrator Release Console</span>
          </div>
        )}

        {/* Zone 3: Primary Action */}
        <div className="flex items-center gap-3 shrink-0">
          {!isAdminView ? (
            <>
              {supportContacts?.hasWhatsapp && (
                <a
                  href={supportContacts.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="md:hidden inline-flex items-center gap-1 px-2.5 py-2 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  title="Help & Support via WhatsApp"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>Support</span>
                </a>
              )}
              {supportContacts?.hasHelpline && (
                <a
                  href={supportContacts.helplineTelUrl}
                  className="md:hidden inline-flex items-center gap-1 px-2.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  title={`Call Helpline ${supportContacts.helplineDisplay}`}
                >
                  <Phone className="w-3.5 h-3.5" />
                  <span>Call</span>
                </a>
              )}
              {onOpenMemberPortal && (
                <button
                  type="button"
                  onClick={onOpenMemberPortal}
                  className="md:hidden inline-flex items-center gap-1 px-2.5 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  title="Open Member Referral Dashboard"
                >
                  <Gift className="w-3.5 h-3.5" />
                  <span>Referrals</span>
                </button>
              )}
              <button
                type="button"
                onClick={onToggleAdmin}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 hover:text-blue-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>Admin Login</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onDownloadClick}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm hover:shadow transition-all whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Download APK {latestRelease ? `v${latestRelease.version_name}` : ''}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onToggleAdmin}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <span>Back to Public Portal</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
