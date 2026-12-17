import {
  ShieldCheck, ScanSearch, PackageSearch, CodeXml, KeyRound, FlaskConical, Gauge, ClipboardCheck, Sparkles, ExternalLink,
} from 'lucide-react';

const REPO = 'https://github.com/agit8or1/St0r';

/**
 * Set to true only once ExploitHound repository scanning is verified as configured for St0r, with evidence
 * (docs/ENGINEERING_STANDARDS.md, 2.9). Until then the card does not mention it.
 */
const EXPLOITHOUND_ACTIVE = false;

// Practices St0r actually follows, each backed by a check or process in docs/ENGINEERING_STANDARDS.md.
// These describe how St0r is built, not the live state of any check: no scores or "passing" marks here.
const PRACTICES = [
  { icon: ScanSearch, label: 'Automated Security Analysis' },
  { icon: PackageSearch, label: 'CVE & Dependency Monitoring' },
  { icon: CodeXml, label: 'Code Quality Reviews' },
  { icon: KeyRound, label: 'Credential Protection' },
  { icon: FlaskConical, label: 'Regression Testing' },
  { icon: Gauge, label: 'Performance Reviews' },
  { icon: ClipboardCheck, label: 'Routine Security Audits' },
  { icon: Sparkles, label: 'AI-Assisted Code Review' },
];

const LINKS = [
  { href: `${REPO}/blob/main/SECURITY.md`, label: 'Security Policy' },
  { href: `${REPO}/security/advisories/new`, label: 'Report a Vulnerability' },
  { href: REPO, label: 'GitHub Repository' },
  { href: `${REPO}/actions`, label: 'View Automated Checks' },
  ...(EXPLOITHOUND_ACTIVE ? [{ href: 'https://exploithound.com', label: 'ExploitHound' }] : []),
];

/** The About page's Security & Code Quality section: a short, plain statement of how St0r is built. */
export function SecurityQualityCard() {
  return (
    <section className="card" aria-labelledby="security-quality-heading">
      <h3 id="security-quality-heading" className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-2 flex items-center gap-2">
        <ShieldCheck className="h-5 w-5 text-primary-600 dark:text-primary-400" aria-hidden="true" />
        Security &amp; Code Quality
      </h3>
      <p className="text-sm text-gray-700 dark:text-gray-300 mb-4 leading-relaxed">
        Security and reliability are built into our development process through routine code reviews, automated
        security analysis, vulnerability monitoring and continuous testing.
        {EXPLOITHOUND_ACTIVE && (
          <> Additional repository security analysis is performed using ExploitHound, providing another layer of
            automated vulnerability detection and code review.</>
        )}
      </p>
      <ul className="grid gap-2 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 mb-4">
        {PRACTICES.map(({ icon: Icon, label }) => (
          <li key={label} className="flex items-center gap-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40 px-3 py-2 text-sm text-gray-800 dark:text-gray-200">
            <Icon className="h-4 w-4 shrink-0 text-primary-600 dark:text-primary-400" aria-hidden="true" />
            <span>{label}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-gray-600 dark:text-gray-400 mb-3">
        No software can be guaranteed free of vulnerabilities. If you discover a potential security concern, please
        report it privately as described in our Security Policy.
      </p>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {LINKS.map(({ href, label }) => (
          <a
            key={label}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm text-primary-600 dark:text-primary-400 hover:text-primary-700 dark:hover:text-primary-300 hover:underline inline-flex items-center gap-1.5"
          >
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            {label}
          </a>
        ))}
      </div>
    </section>
  );
}
