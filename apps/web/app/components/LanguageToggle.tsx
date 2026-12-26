"use client";

export type Language = "en" | "id";

export function LanguageToggle({ language, onChange, label = "Language" }: { language: Language; onChange: (language: Language) => void; label?: string }) {
  return (
    <div className="language-toggle" role="group" aria-label={label}>
      <button type="button" className={language === "en" ? "language-active" : "language"} aria-pressed={language === "en"} lang="en" onClick={() => onChange("en")}>EN</button>
      <button type="button" className={language === "id" ? "language-active" : "language"} aria-pressed={language === "id"} lang="id" onClick={() => onChange("id")}>ID</button>
    </div>
  );
}
