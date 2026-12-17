"use client";

import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, ChevronDown, Plus, X } from "lucide-react";
import { createCompany, createContactRecord, listCompanies } from "@/app/actions/crm-records";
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
    <RecordDialog title="New contact" subtitle="Pick their company from the list, or add a new one." submitLabel="Add contact" isPending={isPending} error={error} duplicate={duplicate} onSubmit={submit} onClosed={onClosed}>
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

/** A drop-down of every company that filters as you type, with a way to add one that isn't listed. */
function CompanyPicker({ company, onChange }: { company: Company | null; onChange: (company: Company | null) => void }) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // The name being added; null while picking from the list.
  const [newName, setNewName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isAdding, startAdding] = useTransition();

  useEffect(() => {
    listCompanies()
      .then(setCompanies)
      .catch(() => {
        setCompanies([]);
        setError("The company list didn't load. Close this and try again.");
      });
  }, []);

  const term = query.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!companies || !term) return companies ?? [];
    const found = companies.filter((c) => c.name.toLowerCase().includes(term));
    // Names that start with what was typed come first.
    return [...found.filter((c) => c.name.toLowerCase().startsWith(term)), ...found.filter((c) => !c.name.toLowerCase().startsWith(term))];
  }, [companies, term]);

  const choose = (c: Company) => {
    onChange(c);
    setOpen(false);
    setQuery("");
    setError(null);
  };
  const move = (next: number) => {
    const index = Math.max(0, Math.min(next, matches.length - 1));
    setActive(index);
    listRef.current?.children[index]?.scrollIntoView({ block: "nearest" });
  };
  const startAdd = () => {
    setNewName(query.trim());
    setOpen(false);
    setError(null);
  };
  const add = () => {
    const name = newName?.trim();
    if (!name) {
      setError("Add the company's name.");
      return;
    }
    startAdding(async () => {
      setError(null);
      const result = await createCompany({ name }).catch(() => ({ error: FAILED }) as Awaited<ReturnType<typeof createCompany>>);
      if (result.id) {
        const made = { id: result.id, name, detail: null };
        setCompanies((all) => [...(all ?? []), made].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" })));
        setNewName(null);
        choose(made);
      } else if (result.duplicate) setError(`${result.duplicate.label} is already in the list. Go back and pick it.`);
      else setError(result.error ?? FAILED);
    });
  };

  if (newName !== null) {
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <label className={LABEL}>
          New company name
          <input
            autoFocus
            autoComplete="off"
            maxLength={200}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              if (!isAdding) add();
            }}
            className={FIELD}
          />
        </label>
        {error && <p role="alert" className="mt-1.5 text-sm text-rose-700">{error}</p>}
        <div className="mt-2 flex gap-2">
          <button type="button" disabled={isAdding} onClick={add} className={buttonClass("primary", "sm")}>{isAdding ? "Adding..." : "Add company"}</button>
          <button
            type="button"
            disabled={isAdding}
            onClick={() => {
              setNewName(null);
              setError(null);
            }}
            className={buttonClass("ghost", "sm")}
          >
            Back to list
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <label className={LABEL} htmlFor={`${listId}-input`}>Company</label>
      <div className="relative">
        <Building2 aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 mt-0.5 h-4 w-4 -translate-y-1/2 text-slate-500" strokeWidth={2} />
        <input
          ref={inputRef}
          id={`${listId}-input`}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={`${listId}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && matches[active] ? `${listId}-${active}` : undefined}
          // Keeps the browser's own contact suggestions out of the way.
          autoComplete="off"
          name="crm-record-search"
          data-1p-ignore
          data-lpignore="true"
          placeholder="Select a company"
          value={open ? query : (company?.name ?? "")}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (open) move(active + (e.key === "ArrowDown" ? 1 : -1));
              else setOpen(true);
            } else if (e.key === "Enter") {
              // Enter picks from the list here; it doesn't save the contact.
              e.preventDefault();
              if (open && matches[active]) choose(matches[active]);
            } else if (e.key === "Escape" && open) {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }
          }}
          className={`${FIELD} cursor-pointer pl-9 pr-9 placeholder:text-slate-500`}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={open ? "Close the company list" : "Open the company list"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setOpen(!open);
            inputRef.current?.focus();
          }}
          className="absolute inset-y-0 right-0 mt-1 flex items-center px-3 text-slate-500 hover:text-slate-900"
        >
          <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} strokeWidth={2} />
        </button>
      </div>
      {open && (
        // Keeping focus in the box means a click here lands before the list closes.
        <div onMouseDown={(e) => e.preventDefault()} className="mt-1.5 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-card">
          {companies === null ? (
            <p className="px-3 py-2 text-sm text-slate-500">Loading companies...</p>
          ) : (
            <>
              <ul ref={listRef} id={`${listId}-list`} role="listbox" aria-label="Companies" className="max-h-52 overflow-y-auto py-1">
                {matches.map((c, i) => (
                  <li
                    key={c.id}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={c.id === company?.id}
                    onClick={() => choose(c)}
                    className={`cursor-pointer px-3 py-1.5 text-sm hover:bg-brand-50 ${i === active ? "bg-slate-100" : ""} ${c.id === company?.id ? "font-medium text-brand-700" : "text-slate-900"}`}
                  >
                    {c.name}
                    {c.detail && <span className="block text-xs font-normal text-slate-500">{c.detail}</span>}
                  </li>
                ))}
              </ul>
              {matches.length === 0 && <p className="px-3 pb-2 text-sm text-slate-500">No company matches that name.</p>}
            </>
          )}
          <button type="button" onClick={startAdd} className="flex w-full items-center gap-1.5 border-t border-slate-200 px-3 py-2.5 text-left text-sm font-medium text-brand-700 hover:bg-brand-50">
            <Plus aria-hidden="true" className="h-4 w-4 shrink-0" strokeWidth={2.25} />
            <span className="min-w-0 truncate">{query.trim() ? `Add "${query.trim()}" as a new company` : "Add a new company"}</span>
          </button>
        </div>
      )}
      {error && <p role="alert" className="mt-1.5 text-sm text-rose-700">{error}</p>}
    </div>
  );
}
