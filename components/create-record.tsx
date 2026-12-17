"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, Plus, X } from "lucide-react";
import { createCompany, createContactRecord, searchCompanies } from "@/app/actions/crm-records";
import { buttonClass } from "@/components/ui/button";
import { useFeedback } from "@/components/ui/feedback";
import { NAICS_SECTORS, industryLabelForCode } from "@/lib/industries/naics";
import { CLIENT_TYPES } from "@/lib/leads/classification";

const FIELD =
  "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-100";
const LABEL = "block text-sm font-medium text-slate-700";
const FAILED = "That didn't save. Please try again.";

type Duplicate = { label: string; href: string };
type Company = { id: string; name: string; detail: string | null };

/** The popup both forms share: title, fields, the "already here" warning, and the buttons. */
function RecordDialog({
  title,
  subtitle,
  submitLabel,
  isPending,
  error,
  duplicate,
  onSubmit,
  onClosed,
  children,
}: {
  title: string;
  subtitle: string;
  submitLabel: string;
  isPending: boolean;
  error: string | null;
  duplicate: Duplicate | null;
  onSubmit: () => void;
  onClosed: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby="create-record-title"
      onClose={onClosed}
      onCancel={(e) => {
        if (isPending) e.preventDefault();
      }}
      className="animate-pop m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-xl bg-white p-0 text-left shadow-popover backdrop:bg-ink-950/50"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!isPending) onSubmit();
        }}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 id="create-record-title" className="text-lg font-semibold text-slate-900">{title}</h2>
            <p className="mt-0.5 text-sm text-slate-600">{subtitle}</p>
          </div>
          <button type="button" aria-label="Close" disabled={isPending} onClick={() => ref.current?.close()} className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900">
            <X className="h-4 w-4" strokeWidth={2} />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          {children}
          {duplicate && (
            <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Already in the CRM:{" "}
              <Link href={duplicate.href} onClick={() => ref.current?.close()} className="font-medium underline">
                {duplicate.label}
              </Link>
              . Open that one, or add this as a separate record.
            </p>
          )}
          {error && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3">
          <button type="button" disabled={isPending} onClick={() => ref.current?.close()} className={buttonClass("secondary")}>Cancel</button>
          <button type="submit" disabled={isPending} className={buttonClass("primary")}>
            {isPending ? "Adding..." : duplicate ? "Add anyway" : submitLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** A page's own button for adding a contact or a company. */
export function CreateRecordButton({ kind }: { kind: "contact" | "company" }) {
  const [open, setOpen] = useState(false);
  const Dialog = kind === "contact" ? NewContactDialog : NewCompanyDialog;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`${buttonClass("primary")} whitespace-nowrap`}>
        <Plus className="h-4 w-4" strokeWidth={2.25} />
        New {kind}
      </button>
      {open && <Dialog onClosed={() => setOpen(false)} />}
    </>
  );
}

export function NewCompanyDialog({ onClosed }: { onClosed: () => void }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [isPending, startTransition] = useTransition();
  const [values, setValues] = useState({ name: "", website: "", phone: "", industry: "", clientType: "", address: "", community: "" });
  const [error, setError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<Duplicate | null>(null);

  const set = (patch: Partial<typeof values>) => {
    setValues((v) => ({ ...v, ...patch }));
    // The warning was about the old name.
    if (patch.name !== undefined) setDuplicate(null);
  };

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await createCompany({ ...values, allowDuplicate: !!duplicate }).catch(() => ({ error: FAILED }) as Awaited<ReturnType<typeof createCompany>>);
      if (result.id) {
        toast(result.error ?? `${values.name.trim()} added`, result.error ? "error" : undefined);
        onClosed();
        router.push(`/companies/${result.id}`);
      } else if (result.duplicate) setDuplicate(result.duplicate);
      else setError(result.error ?? FAILED);
    });
  }

  return (
    <RecordDialog title="New company" subtitle="Only the name is needed. You can fill in the rest later." submitLabel="Add company" isPending={isPending} error={error} duplicate={duplicate} onSubmit={submit} onClosed={onClosed}>
      <label className={LABEL}>
        Company name
        <input required autoFocus maxLength={200} value={values.name} onChange={(e) => set({ name: e.target.value })} className={FIELD} />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={LABEL}>
          Website
          <input inputMode="url" placeholder="example.com" value={values.website} onChange={(e) => set({ website: e.target.value })} className={FIELD} />
        </label>
        <label className={LABEL}>
          Phone
          <input type="tel" value={values.phone} onChange={(e) => set({ phone: e.target.value })} className={FIELD} />
        </label>
        <label className={LABEL}>
          Industry
          <select value={values.industry} onChange={(e) => set({ industry: e.target.value })} className={FIELD}>
            <option value="">Not set</option>
            {NAICS_SECTORS.map((sector) => (
              <optgroup key={sector.code} label={sector.title}>
                {sector.subsectors.map((sub) => <option key={sub.code} value={industryLabelForCode(sub.code)!}>{sub.title}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label className={LABEL}>
          Client type
          <select value={values.clientType} onChange={(e) => set({ clientType: e.target.value })} className={FIELD}>
            <option value="">Not set</option>
            {CLIENT_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className={LABEL}>
          Address
          <input value={values.address} onChange={(e) => set({ address: e.target.value })} className={FIELD} />
        </label>
        <label className={LABEL}>
          Community
          <input value={values.community} onChange={(e) => set({ community: e.target.value })} className={FIELD} />
        </label>
      </div>
    </RecordDialog>
  );
}

export function NewContactDialog({ onClosed }: { onClosed: () => void }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [isPending, startTransition] = useTransition();
  const [values, setValues] = useState({ firstName: "", lastName: "", title: "", email: "", phone: "" });
  const [company, setCompany] = useState<Company | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<Duplicate | null>(null);

  const set = (patch: Partial<typeof values>) => {
    setValues((v) => ({ ...v, ...patch }));
    if (patch.email !== undefined) setDuplicate(null);
  };

  function submit() {
    setError(null);
    if (!company) {
      setError("Choose the company they work for, or add it as a new one.");
      return;
    }
    startTransition(async () => {
      const result = await createContactRecord({ ...values, companyId: company.id, allowDuplicate: !!duplicate }).catch(() => ({ error: FAILED }) as Awaited<ReturnType<typeof createContactRecord>>);
      if (result.leadId) {
        toast(`${`${values.firstName} ${values.lastName}`.trim()} added to ${company.name}`);
        onClosed();
        router.push(`/leads/${result.leadId}`);
      } else if (result.duplicate) setDuplicate(result.duplicate);
      else setError(result.error ?? FAILED);
    });
  }

  return (
    <RecordDialog title="New contact" subtitle="Every contact belongs to a company." submitLabel="Add contact" isPending={isPending} error={error} duplicate={duplicate} onSubmit={submit} onClosed={onClosed}>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={LABEL}>
          First name
          <input required autoFocus maxLength={100} value={values.firstName} onChange={(e) => set({ firstName: e.target.value })} className={FIELD} />
        </label>
        <label className={LABEL}>
          Last name
          <input maxLength={100} value={values.lastName} onChange={(e) => set({ lastName: e.target.value })} className={FIELD} />
        </label>
      </div>
      <CompanyPicker company={company} onChange={setCompany} />
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={LABEL}>
          Email
          <input type="email" value={values.email} onChange={(e) => set({ email: e.target.value })} className={FIELD} />
        </label>
        <label className={LABEL}>
          Phone
          <input type="tel" value={values.phone} onChange={(e) => set({ phone: e.target.value })} className={FIELD} />
        </label>
      </div>
      <label className={LABEL}>
        Job title
        <input value={values.title} onChange={(e) => set({ title: e.target.value })} className={FIELD} />
      </label>
    </RecordDialog>
  );
}

/** Finds a company by name, or adds one by name without leaving the form. */
function CompanyPicker({ company, onChange }: { company: Company | null; onChange: (company: Company | null) => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Company[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isAdding, startAdding] = useTransition();
  const term = query.trim();

  useEffect(() => {
    if (term.length < 2) return;
    let current = true;
    const timer = setTimeout(() => {
      searchCompanies(term)
        .then((found) => current && setResults(found))
        .catch(() => current && setError("The company search didn't work. Please try again."));
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [term]);

  if (company) {
    return (
      <div className={LABEL}>
        Company
        <div className="mt-1 flex items-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-normal text-slate-900">
          <Building2 aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500" strokeWidth={2} />
          <span className="min-w-0 flex-1 truncate">{company.name}</span>
          <button type="button" onClick={() => onChange(null)} className="text-xs font-medium text-brand-700 hover:underline">Change</button>
        </div>
      </div>
    );
  }

  const exact = results?.some((r) => r.name.trim().toLowerCase() === term.toLowerCase());
  const add = () =>
    startAdding(async () => {
      setError(null);
      const result = await createCompany({ name: term }).catch(() => ({ error: FAILED }) as Awaited<ReturnType<typeof createCompany>>);
      if (result.id) onChange({ id: result.id, name: term, detail: null });
      else if (result.duplicate) setError(`${result.duplicate.label} is already in the CRM. Search for it and pick it from the list.`);
      else setError(result.error ?? FAILED);
    });

  return (
    <div>
      <label className={LABEL}>
        Company
        <input
          type="search"
          placeholder="Type a company name..."
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setResults(null);
            setError(null);
          }}
          onKeyDown={(e) => {
            // Enter here is for the search, not for saving the contact.
            if (e.key === "Enter") e.preventDefault();
          }}
          className={FIELD}
        />
      </label>
      {term.length >= 2 && (
        <div className="mt-1.5 overflow-hidden rounded-lg border border-slate-200">
          {results === null ? (
            !error && <p className="px-3 py-2 text-sm text-slate-500">Searching...</p>
          ) : (
            <ul className="max-h-52 divide-y divide-slate-100 overflow-y-auto">
              {results.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => onChange(r)} className="block w-full px-3 py-2 text-left text-sm text-slate-900 hover:bg-brand-50 focus-visible:bg-brand-50 focus-visible:outline-none">
                    {r.name}
                    {r.detail && <span className="block text-xs text-slate-500">{r.detail}</span>}
                  </button>
                </li>
              ))}
              {!exact && (
                <li>
                  <button type="button" disabled={isAdding} onClick={add} className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-sm font-medium text-brand-700 hover:bg-brand-50 focus-visible:bg-brand-50 focus-visible:outline-none">
                    <Plus aria-hidden="true" className="h-4 w-4 shrink-0" strokeWidth={2.25} />
                    {isAdding ? "Adding..." : `Add "${term}" as a new company`}
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-1.5 text-sm text-rose-700">{error}</p>}
    </div>
  );
}
