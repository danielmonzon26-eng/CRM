"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth/session";
import { parseIndustry } from "@/lib/industries/naics";
import { isClientType } from "@/lib/leads/classification";
import { EMAIL_PATTERN, cleanWebsite } from "@/lib/leads/quick-edit";
import { fetchAllPages } from "@/lib/supabase/paginate";
import { createClient } from "@/lib/supabase/server";
import { extractDomain, normalizeName } from "@/lib/text";

type Supabase = Awaited<ReturnType<typeof createClient>>;
/** A record that looks like the one being added, so the form can ask before making another. */
type Duplicate = { label: string; href: string };

const likeExact = (value: string) => value.replace(/[%_\\]/g, (c) => `\\${c}`);
const clean = (value: string | undefined) => value?.trim().replace(/\s+/g, " ") || null;

function revalidateRecords() {
  revalidatePath("/");
  revalidatePath("/crm", "layout");
  revalidatePath("/companies");
  revalidatePath("/contacts");
  revalidatePath("/leads");
}

/** Every company, A to Z, for the New contact form's drop-down. */
export async function listCompanies(): Promise<{ id: string; name: string; detail: string | null }[]> {
  if (!(await getCurrentUser())) return [];
  const supabase = await createClient();
  const rows = await fetchAllPages((from, to) =>
    supabase.from("companies").select("id, name, address_line, community").order("name").order("id").range(from, to)
  );
  return rows
    .map((c) => ({ id: c.id, name: c.name, detail: c.address_line ?? c.community }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}

/** The company's CRM record, which its contacts hang off. A new one starts Not Engaged, so it isn't a lead yet. */
async function recordFor(supabase: Supabase, companyId: string, clientType: string | null = null): Promise<string | null> {
  const find = () => supabase.from("leads").select("id").eq("company_id", companyId).maybeSingle();
  const { data: existing, error: findError } = await find();
  if (findError) return null;
  if (existing) return existing.id;
  const { data, error } = await supabase.from("leads").insert({ company_id: companyId, engagement: "not_engaged", client_type: clientType }).select("id").single();
  // Someone else made it at the same moment: there is one per company, so use theirs.
  if (error?.code === "23505") return (await find()).data?.id ?? null;
  return data?.id ?? null;
}

export async function createCompany(input: {
  name: string;
  website?: string;
  phone?: string;
  industry?: string;
  clientType?: string;
  address?: string;
  community?: string;
  /** Set once the person has seen the same-name warning. */
  allowDuplicate?: boolean;
}): Promise<{ error?: string; duplicate?: Duplicate; id?: string }> {
  if (!(await getCurrentUser())) return { error: "Sign in first." };
  const name = clean(input.name);
  if (!name) return { error: "Add a company name." };
  if (name.length > 200) return { error: "Keep the company name under 200 characters." };
  const website = cleanWebsite(input.website?.trim() ?? "");
  if (website === null) return { error: "Check the website address." };
  const industry = input.industry || null;
  if (industry && !parseIndustry(industry)) return { error: "Choose an industry from the list." };
  const clientType = input.clientType || null;
  if (clientType && !isClientType(clientType)) return { error: "That isn't a valid client type." };
  const address = clean(input.address);

  const supabase = await createClient();
  const normalized = normalizeName(name);
  const { data: same, error: sameError } = await supabase.from("companies").select("id, name, address_line").eq("normalized_name", normalized).limit(50);
  if (sameError) return { error: "The company wasn't added. Please try again." };
  // The licence sync finds a company by its name and address, so those two together stay unique.
  const twin = same.find((c) => (c.address_line ?? null) === address);
  if (twin && input.allowDuplicate) {
    return { error: `${twin.name} is already here with the same address. Add a different address to tell them apart.` };
  }
  if (same.length > 0 && !input.allowDuplicate) {
    const match = twin ?? same[0];
    return { duplicate: { label: match.address_line ? `${match.name}, ${match.address_line}` : match.name, href: `/companies/${match.id}` } };
  }

  const { data: company, error } = await supabase
    .from("companies")
    .insert({
      name,
      normalized_name: normalized,
      website: website || null,
      domain: extractDomain(website),
      phone: clean(input.phone),
      industry,
      naics_code: parseIndustry(industry)?.code ?? null,
      address_line: address,
      community: clean(input.community),
    })
    .select("id")
    .single();
  if (error || !company) return { error: "The company wasn't added. Please try again." };

  // Client type is kept on the CRM record, so only a company with one needs it now.
  const recorded = clientType ? await recordFor(supabase, company.id, clientType) : true;
  revalidateRecords();
  return recorded ? { id: company.id } : { id: company.id, error: "The company was added, but its client type didn't save. You can set it on the company." };
}

export async function createContactRecord(input: {
  firstName: string;
  lastName: string;
  companyId: string;
  title?: string;
  email?: string;
  phone?: string;
  /** Set once the person has seen the same-email warning. */
  allowDuplicate?: boolean;
}): Promise<{ error?: string; duplicate?: Duplicate; leadId?: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in first." };
  const firstName = clean(input.firstName);
  if (!firstName) return { error: "Add a first name." };
  const fullName = [firstName, clean(input.lastName)].filter(Boolean).join(" ");
  if (fullName.length > 200) return { error: "Keep the name under 200 characters." };
  const email = clean(input.email);
  if (email && !EMAIL_PATTERN.test(email)) return { error: "Check the email address." };
  if (!input.companyId) return { error: "Choose the company they work for." };

  const supabase = await createClient();
  if (email && !input.allowDuplicate) {
    const { data: same, error } = await supabase.from("contacts").select("full_name, lead_id").ilike("email", likeExact(email)).limit(1);
    if (error) return { error: "The contact wasn't added. Please try again." };
    if (same.length > 0) return { duplicate: { label: `${same[0].full_name} (${email})`, href: `/leads/${same[0].lead_id}` } };
  }

  const leadId = await recordFor(supabase, input.companyId);
  if (!leadId) return { error: "The contact wasn't added. Please try again." };
  const { count, error: countError } = await supabase.from("contacts").select("id", { count: "exact", head: true }).eq("lead_id", leadId);
  const { error } = await supabase.from("contacts").insert({
    lead_id: leadId,
    full_name: fullName,
    title: clean(input.title),
    email,
    phone: clean(input.phone),
    source: "manual",
    // The first person at a company is its primary contact.
    is_primary: !countError && count === 0,
  });
  if (error) return { error: "The contact wasn't added. Please try again." };
  await supabase.from("activities").insert({ lead_id: leadId, actor_id: user.id, type: "note", body: `Added contact: ${fullName}` });

  revalidateRecords();
  revalidatePath(`/leads/${leadId}`);
  revalidatePath(`/companies/${input.companyId}`);
  return { leadId };
}
