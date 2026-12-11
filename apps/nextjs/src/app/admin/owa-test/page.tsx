"use client";

/**
 * TEMPORARY: lets testers open the OWA -> teaching materials flow without
 * hand-editing the URL. Delete this folder once the model update test is done.
 */
import { useState } from "react";

const DOC_TYPES = [
  "additional-comprehension",
  "additional-glossary",
  "additional-starter-quiz",
  "additional-exit-quiz",
] as const;

/**
 * Reads slugs from an OWA lesson URL, e.g.
 * .../teachers/programmes/<programmeSlug>/units/<unitSlug>/lessons/<lessonSlug>
 * .../teachers/lessons/<lessonSlug>
 */
function parseOwaLessonUrl(link: string) {
  let segments: string[];
  try {
    segments = new URL(link.trim()).pathname.split("/").filter(Boolean);
  } catch {
    return null;
  }
  const slugAfter = (key: string) => {
    const index = segments.indexOf(key);
    return index === -1 ? undefined : segments[index + 1];
  };
  const lessonSlug = slugAfter("lessons");
  if (!lessonSlug) {
    return null;
  }
  return { lessonSlug, programmeSlug: slugAfter("programmes") };
}

export default function OwaTestPage() {
  const [link, setLink] = useState("");
  const [docType, setDocType] = useState<string>(DOC_TYPES[0]);

  const parsed = link.trim() ? parseOwaLessonUrl(link) : null;
  let generatedPath: string | null = null;
  if (parsed) {
    const params = new URLSearchParams({
      lessonSlug: parsed.lessonSlug,
      docType,
    });
    if (parsed.programmeSlug) {
      params.set("programmeSlug", parsed.programmeSlug);
    }
    generatedPath = `/aila/teaching-materials?${params.toString()}`;
  }

  return (
    <div className="mx-auto max-w-md space-y-4 p-8">
      <h1 className="text-2xl font-bold">OWA teaching materials test</h1>

      <label className="block">
        OWA lesson link
        <input
          value={link}
          onChange={(e) => setLink(e.target.value)}
          placeholder="https://www.thenational.academy/teachers/programmes/…/lessons/…"
          className="mt-1 w-full border p-2"
        />
      </label>

      <label className="block">
        Material type
        <select
          value={docType}
          onChange={(e) => setDocType(e.target.value)}
          className="mt-1 w-full border p-2"
        >
          {DOC_TYPES.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      </label>

      {link.trim() && !parsed && (
        <p className="text-red-600">Couldn't find a lesson in that link</p>
      )}

      {generatedPath && (
        <div className="space-y-2">
          <p>Generated link:</p>
          <code className="block break-all border p-2">
            {`${typeof window === "undefined" ? "" : window.location.origin}${generatedPath}`}
          </code>
          {/* Plain anchor (not next/link) so it does a full page load, like a real OWA link */}
          <a href={generatedPath} className="block underline">
            Open it
          </a>
        </div>
      )}
    </div>
  );
}
