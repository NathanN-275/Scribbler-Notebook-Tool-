"use client";

import Link from "next/link";
import { useEffect } from "react";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return <main className="editor-state">
    <div className="state-box" role="alert">
      <p>Something went wrong while showing this page. Your notes are still saved in this browser.</p>
      <div className="dialog-actions">
        <button type="button" className="button button-outline" onClick={reset}>Try again</button>
        <Link href="/library" className="button button-primary">Go to library</Link>
      </div>
    </div>
  </main>;
}
