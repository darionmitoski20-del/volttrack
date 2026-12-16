/**
 * Sales demo branding: open the app with ?company=Stanley%20Electric and, for demo
 * (anonymous) visitors only, the company is shown under that name in this tab.
 * Nothing is written to the database: the shared demo company keeps its own name.
 */
const KEY = 'volttrack-demo-company';

/** Call once at startup, before the router can change the URL. */
export function captureDemoCompany(): void {
  try {
    const name = (new URLSearchParams(window.location.search).get('company') ?? '').trim().slice(0, 60);
    if (name) sessionStorage.setItem(KEY, name);
  } catch {
    /* storage off: no branding */
  }
}

export function demoCompanyName(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** Shows the demo name in place of the company's own, for demo visitors only. */
export function brandCompany<T extends { name: string }>(company: T, isDemoVisitor: boolean): T {
  const name = isDemoVisitor ? demoCompanyName() : null;
  return name ? { ...company, name } : company;
}
