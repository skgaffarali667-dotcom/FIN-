import React from 'react';
import { Sparkles, CheckCircle2, Shield, Zap, ArrowRight } from 'lucide-react';
import { AppRelease } from '../types/release';

interface WhatsNewSectionProps {
  release: AppRelease | null;
  onScrollToInstall: () => void;
}

export const WhatsNewSection: React.FC<WhatsNewSectionProps> = ({ release, onScrollToInstall }) => {
  if (!release) return null;

  // Split release notes by newlines or bullet points
  const rawBullets = release.release_notes
    .split('\n')
    .map(line => line.replace(/^[•\-\*]\s*/, '').trim())
    .filter(line => line.length > 0);

  const bullets =
    rawBullets.length > 0
      ? rawBullets
      : [`Official FINVOYAGE Android APK release v${release.version_name} (Code ${release.version_code}).`];

  return (
    <section id="whats-new" className="py-16 bg-white border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="max-w-3xl mx-auto">
          {/* Section Heading */}
          <div className="text-center mb-10">
            <div className="flex items-center justify-center gap-2 text-xs font-semibold text-blue-600 uppercase tracking-wider mb-2">
              <Sparkles className="w-4 h-4" />
              <span>Changelog &amp; Features</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight text-balance">
              {release.release_title?.trim() || `What's New in FINVOYAGE v${release.version_name}`}
            </h2>
            <p className="mt-2 text-sm text-slate-500">
              Published build v{release.version_name} (Version Code: {release.version_code})
            </p>
          </div>

          {/* Release Notes Card */}
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs">
            <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider text-slate-700 mb-6 flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-500" />
              Key Highlights & Improvements
            </h3>

            <ul className="space-y-4">
              {bullets.map((bullet, idx) => (
                <li key={idx} className="flex items-start gap-3.5">
                  <CheckCircle2 className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                  <span className="text-sm sm:text-base text-slate-700 leading-relaxed font-normal">
                    {bullet}
                  </span>
                </li>
              ))}
            </ul>

            {/* Trust and Safety Footer Strip */}
            <div className="mt-8 pt-6 border-t border-slate-200/80 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-slate-500">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-emerald-600" />
                <span>Package verified: <code className="font-mono text-slate-700">{release.package_name}</code></span>
              </div>
              <button
                type="button"
                onClick={onScrollToInstall}
                className="font-semibold text-blue-600 hover:text-blue-800 flex items-center gap-1 cursor-pointer"
              >
                <span>Read Installation Instructions</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
