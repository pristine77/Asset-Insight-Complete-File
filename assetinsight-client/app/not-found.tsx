import type { Metadata } from "next";
import Link from "next/link";
import BrandLockup from "@/components/auth/BrandLockup";

export const metadata: Metadata = {
  title: "Page not found",
};

/*
   PAGE NOT FOUND (owner, 2026-11-28, "do 5-9"). A wrong address such as
   /drafts showed Next.js's plain, unbranded "404 | This page could not be
   found." with no way back. Every unmatched address now gets this page in
   the website's own look, with one way back: the dashboard. A signed-out
   visitor who follows it is sent on to sign in by the existing auth proxy,
   as for any signed-in page.

   The way back is a link in the website's own primary-button style
   (app-button app-button--primary, as on the workspace picker). Tailwind
   colour classes cannot do it: globals.css sets "a { color: inherit }"
   outside Tailwind's layers, which turned the text dark on the blue.
*/
export default function NotFound() {
  return (
    <main className="grid min-h-screen place-items-center bg-[var(--app-bg)] px-4 py-10 text-[var(--app-text)]">
      <div className="flex w-full max-w-md flex-col items-center gap-6">
        <BrandLockup compact />
        <section
          aria-labelledby="not-found-title"
          className="w-full rounded-xl border border-[var(--app-border)] bg-[var(--app-panel)] px-6 py-9 text-center shadow-sm sm:px-10"
        >
          <p className="text-5xl font-semibold tracking-tight text-[var(--app-accent)]">404</p>
          <h1 id="not-found-title" className="mt-4 text-2xl font-semibold tracking-tight">
            Page not found
          </h1>
          <p className="mt-2 leading-7 text-[var(--app-text-muted)]">
            The address may be old or mistyped.
          </p>
          <Link
            href="/dashboard"
            className="app-button app-button--primary mt-7"
          >
            Back to dashboard
          </Link>
        </section>
      </div>
    </main>
  );
}
