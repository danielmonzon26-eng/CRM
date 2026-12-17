"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth/session";
import { calgaryDateKey, fromDateTimeInput } from "@/lib/events/format";
import { isPlatform, isPostStatus, readinessIssues } from "@/lib/marketing/constants";
import { getPromotionTimeline } from "@/lib/marketing/promotion-queries";
import { createClient } from "@/lib/supabase/server";
import type { SocialPlatform, SocialPostStatus } from "@/lib/supabase/types";

type Result = { error?: string; id?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAVE_FAILED = "That didn't save. Please try again.";

function revalidate() {
  revalidatePath("/marketing", "layout");
  revalidatePath("/", "layout");
}

export type PostInput = {
  id: string | null;
  title: string;
  caption: string;
  initiativeId: string | null;
  /** datetime-local value in Calgary time, or "" for not scheduled yet. */
  scheduledAt: string;
  channelIds: string[];
  /** The uploaded image; null removes it; undefined leaves it as it is. */
  image?: { path: string; name: string } | null;
  /** save keeps the current status (new posts start as Requested). */
  intent: "save" | "submit" | "approve";
};

async function platformsFor(supabase: Awaited<ReturnType<typeof createClient>>, channelIds: string[]): Promise<SocialPlatform[] | null> {
  if (channelIds.length === 0) return [];
  const { data, error } = await supabase.from("marketing_channels").select("id, platform").in("id", channelIds);
  if (error || !data || data.length !== new Set(channelIds).size) return null;
  return data.map((c) => c.platform).filter(isPlatform);
}

export async function savePost(input: PostInput): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in first." };
  const isAdmin = user.role === "admin";

  const title = input.title.trim();
  const caption = input.caption.replace(/\r\n/g, "\n");
  if (!title) return { error: "Give the post a short title, so the team can find it." };
  if (title.length > 200) return { error: "Keep the title under 200 characters." };
  if (input.id && !UUID.test(input.id)) return { error: "That post wasn't found." };
  if (input.initiativeId && !UUID.test(input.initiativeId)) return { error: "Choose an initiative from the list." };
  const channelIds = [...new Set(input.channelIds)];
  if (channelIds.some((c) => !UUID.test(c))) return { error: "Choose channels from the list." };
  if (input.image && (!input.image.path.startsWith("posts/") || input.image.path.includes(".."))) return { error: "That image upload wasn't recognised. Please add it again." };
  if (input.intent === "approve" && !isAdmin) return { error: "Only an admin can approve posts." };

  let scheduledAt: string | null = null;
  if (input.scheduledAt) {
    try {
      scheduledAt = fromDateTimeInput(input.scheduledAt);
    } catch {
      return { error: "Check the date and time." };
    }
  }

  const supabase = await createClient();
  const platforms = await platformsFor(supabase, channelIds);
  if (platforms === null) return { error: "One of those channels no longer exists. Refresh and try again." };

  let existing: { status: SocialPostStatus; image_path: string | null } | null = null;
  let existingChannels: string[] = [];
  if (input.id) {
    const [{ data, error }, { data: links, error: linksError }] = await Promise.all([
      supabase.from("social_posts").select("status, image_path").eq("id", input.id).maybeSingle(),
      supabase.from("social_post_channels").select("channel_id").eq("post_id", input.id),
    ]);
    if (error || linksError) return { error: SAVE_FAILED };
    if (!data) return { error: "That post wasn't found. It may have been deleted." };
    existing = data;
    existingChannels = (links ?? []).map((l) => l.channel_id);
  }

  const imagePath = input.image === undefined ? existing?.image_path ?? null : input.image?.path ?? null;
  if (input.intent !== "save") {
    const issues = readinessIssues({ caption, platforms, hasImage: !!imagePath });
    if (issues.length) return { error: issues.join(" ") };
  }

  const channelsChanged = existingChannels.length !== channelIds.length || channelIds.some((c) => !existingChannels.includes(c));
  let status: SocialPostStatus = existing?.status ?? "requested";
  if (input.intent === "submit") status = "waiting_approval";
  if (input.intent === "approve") status = "approved";
  // Changing where an approved post goes needs approving again, like changing its words
  // (the database handles the words; channels live in their own table).
  if (input.intent === "save" && status === "approved" && channelsChanged && !isAdmin) status = "waiting_approval";

  const values = {
    title,
    caption,
    initiative_id: input.initiativeId,
    scheduled_at: scheduledAt,
    status,
    ...(input.image !== undefined ? { image_path: input.image?.path ?? null, image_name: input.image?.name.slice(0, 200) ?? null } : {}),
  };

  let id = input.id;
  if (id) {
    const { error } = await supabase.from("social_posts").update(values).eq("id", id);
    if (error) return { error: error.code === "42501" ? "Only an admin can approve posts." : SAVE_FAILED };
  } else {
    const { data, error } = await supabase.from("social_posts").insert(values).select("id").single();
    if (error || !data) return { error: error?.code === "42501" ? "Only an admin can approve posts." : SAVE_FAILED };
    id = data.id;
  }

  if (channelsChanged) {
    const removed = existingChannels.filter((c) => !channelIds.includes(c));
    const added = channelIds.filter((c) => !existingChannels.includes(c));
    if (removed.length) {
      const { error } = await supabase.from("social_post_channels").delete().eq("post_id", id).in("channel_id", removed);
      if (error) return { error: "The post saved, but its channels didn't update. Please try again.", id };
    }
    if (added.length) {
      const { error } = await supabase.from("social_post_channels").insert(added.map((channel_id) => ({ post_id: id!, channel_id })));
      if (error) return { error: "The post saved, but its channels didn't update. Please try again.", id };
    }
  }

  // The old image is no longer used once replaced or removed.
  if (existing?.image_path && input.image !== undefined && existing.image_path !== imagePath) {
    const { error } = await supabase.storage.from("marketing-images").remove([existing.image_path]);
    if (error) console.error("Removing a replaced marketing image failed:", error);
  }

  revalidate();
  return { id: id! };
}

/**
 * Changes only where a post goes, from the quick view. Like the full editor, changing the
 * channels of an approved post sends it back for approval unless an admin does it.
 */
export async function setPostChannels(postId: string, channelIds: string[]): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in first." };
  if (!UUID.test(postId)) return { error: "That post wasn't found." };
  const ids = [...new Set(channelIds)];
  if (ids.some((c) => !UUID.test(c))) return { error: "Choose channels from the list." };

  const supabase = await createClient();
  const platforms = await platformsFor(supabase, ids);
  if (platforms === null) return { error: "One of those channels no longer exists. Refresh and try again." };
  const [{ data: post, error }, { data: links, error: linksError }] = await Promise.all([
    supabase.from("social_posts").select("status").eq("id", postId).maybeSingle(),
    supabase.from("social_post_channels").select("channel_id").eq("post_id", postId),
  ]);
  if (error || linksError) return { error: SAVE_FAILED };
  if (!post) return { error: "That post wasn't found. It may have been deleted." };

  const existing = (links ?? []).map((l) => l.channel_id);
  const removed = existing.filter((c) => !ids.includes(c));
  const added = ids.filter((c) => !existing.includes(c));
  if (!removed.length && !added.length) return { id: postId };
  if (removed.length) {
    const { error: e } = await supabase.from("social_post_channels").delete().eq("post_id", postId).in("channel_id", removed);
    if (e) return { error: SAVE_FAILED };
  }
  if (added.length) {
    const { error: e } = await supabase.from("social_post_channels").insert(added.map((channel_id) => ({ post_id: postId, channel_id })));
    if (e) return { error: SAVE_FAILED };
  }
  if (post.status === "approved" && user.role !== "admin") {
    await supabase.from("social_posts").update({ status: "waiting_approval" }).eq("id", postId);
  }
  revalidate();
  return { id: postId };
}

/** Approve, send back with a note, submit, or mark done, without opening the editor. */
export async function setPostStatus(postId: string, next: SocialPostStatus, note?: string): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in first." };
  if (!UUID.test(postId)) return { error: "That post wasn't found." };
  if (!isPostStatus(next)) return { error: "Choose a status from the list." };
  if (next === "approved" && user.role !== "admin") return { error: "Only an admin can approve posts." };

  const supabase = await createClient();
  const [{ data: post, error }, { data: links, error: linksError }] = await Promise.all([
    supabase.from("social_posts").select("caption, image_path, status").eq("id", postId).maybeSingle(),
    supabase.from("social_post_channels").select("channel_id").eq("post_id", postId),
  ]);
  if (error || linksError) return { error: SAVE_FAILED };
  if (!post) return { error: "That post wasn't found. It may have been deleted." };
  if (post.status === next) return { id: postId };

  // Done can be a post that went out from somewhere else, so it doesn't need to be complete here.
  if (next !== "requested" && next !== "done") {
    const platforms = await platformsFor(supabase, (links ?? []).map((l) => l.channel_id));
    const issues = readinessIssues({ caption: post.caption, platforms: platforms ?? [], hasImage: !!post.image_path });
    if (issues.length) return { error: `Not ready yet: ${issues.join(" ")}` };
  }

  const reviewNote = next === "requested" ? note?.trim().slice(0, 1000) || null : undefined;
  const { error: updateError } = await supabase
    .from("social_posts")
    .update({ status: next, ...(reviewNote !== undefined ? { review_note: reviewNote } : {}) })
    .eq("id", postId);
  if (updateError) return { error: updateError.code === "42501" ? "Only an admin can approve posts." : SAVE_FAILED };
  revalidate();
  return { id: postId };
}

export async function deletePost(postId: string): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in first." };
  if (!UUID.test(postId)) return { error: "That post wasn't found." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("social_posts").delete().eq("id", postId).select("image_path");
  if (error) return { error: "That post wasn't deleted. Please try again." };
  if (!data || data.length === 0) return { error: "Only the person who created this post, or an admin, can delete it." };
  if (data[0].image_path) {
    const { error: storageError } = await supabase.storage.from("marketing-images").remove([data[0].image_path]);
    if (storageError) console.error("Removing a deleted post's image failed:", storageError);
  }
  revalidate();
  return {};
}

export type InitiativeInput = {
  id: string | null;
  name: string;
  objective: string;
  ownerId: string | null;
  eventId: string | null;
  startsOn: string;
  endsOn: string;
  budget: string;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function saveInitiative(input: InitiativeInput): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in first." };
  const name = input.name.trim();
  if (!name) return { error: "Name the initiative." };
  if (input.id && !UUID.test(input.id)) return { error: "That initiative wasn't found." };
  for (const id of [input.ownerId, input.eventId]) if (id && !UUID.test(id)) return { error: "Choose from the lists." };
  if ((input.startsOn && !DATE.test(input.startsOn)) || (input.endsOn && !DATE.test(input.endsOn))) return { error: "Check the dates." };
  if (input.startsOn && input.endsOn && input.endsOn < input.startsOn) return { error: "The end date is before the start date." };
  const budget = input.budget.trim() === "" ? null : Number(input.budget);
  if (budget !== null && (!Number.isFinite(budget) || budget < 0)) return { error: "Enter the budget as an amount in dollars, or leave it blank." };

  const values = {
    name: name.slice(0, 200),
    objective: input.objective.trim() || null,
    owner_id: input.ownerId,
    event_id: input.eventId,
    starts_on: input.startsOn || null,
    ends_on: input.endsOn || null,
    budget,
  };
  const supabase = await createClient();
  if (input.id) {
    const { data, error } = await supabase.from("marketing_initiatives").update(values).eq("id", input.id).select("id");
    if (error) return { error: SAVE_FAILED };
    if (!data?.length) return { error: "That initiative wasn't found. It may have been deleted." };
    revalidate();
    return { id: input.id };
  }
  const { data, error } = await supabase.from("marketing_initiatives").insert(values).select("id").single();
  if (error || !data) return { error: SAVE_FAILED };
  revalidate();
  return { id: data.id };
}

/** Its posts stay, unlinked from it. */
export async function deleteInitiative(id: string): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in first." };
  if (!UUID.test(id)) return { error: "That initiative wasn't found." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("marketing_initiatives").delete().eq("id", id).select("id");
  if (error) return { error: "That initiative wasn't deleted. Please try again." };
  if (!data?.length) return { error: "Only the person who created this initiative, or an admin, can delete it." };
  revalidate();
  return {};
}

export async function saveChannel(input: { id: string | null; platform: string; name: string; handle: string; active: boolean }): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in first." };
  if (user.role !== "admin") return { error: "Only an admin can change channels." };
  if (!isPlatform(input.platform)) return { error: "Choose LinkedIn, Facebook or Instagram." };
  const name = input.name.trim();
  if (!name) return { error: "Name the channel, e.g. Catapult on LinkedIn." };
  if (input.id && !UUID.test(input.id)) return { error: "That channel wasn't found." };
  const values = { platform: input.platform, name: name.slice(0, 120), handle: input.handle.trim().replace(/^@/, "") || null, active: input.active };
  const supabase = await createClient();
  const { error } = input.id
    ? await supabase.from("marketing_channels").update(values).eq("id", input.id)
    : await supabase.from("marketing_channels").insert(values);
  if (error) return { error: error.code === "23505" ? "There's already a channel with that name on this platform." : SAVE_FAILED };
  revalidate();
  return {};
}

export type PromotionInput = {
  id: string | null;
  eventId: string;
  kind: "boost" | "ad";
  name: string;
  postId: string | null;
  platforms: string[];
  startsOn: string;
  endsOn: string;
  amount: string;
  spent: string;
  status: "planned" | "running" | "done";
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function money(value: string): number | null {
  const n = value.trim() === "" ? 0 : Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

export async function savePromotion(input: PromotionInput): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in first." };
  if (!UUID.test(input.eventId) || (input.id && !UUID.test(input.id)) || (input.postId && !UUID.test(input.postId))) return { error: "That wasn't found. Refresh and try again." };
  const name = input.name.trim();
  if (!name) return { error: "Name it, e.g. Boost: 2 weeks to go." };
  if (!["boost", "ad"].includes(input.kind)) return { error: "Choose Boost a post or Run an ad." };
  if (!["planned", "running", "done"].includes(input.status)) return { error: "Choose a status." };
  if (input.kind === "boost" && !input.postId) return { error: "Choose the post to boost, or switch to Run an ad." };
  if (!DAY.test(input.startsOn) || !DAY.test(input.endsOn)) return { error: "Choose the start and end dates." };
  if (input.endsOn < input.startsOn) return { error: "The end date is before the start date." };
  const amount = money(input.amount);
  const spent = money(input.spent);
  if (amount === null || spent === null) return { error: "Enter amounts in dollars, or leave them blank." };
  const platforms = [...new Set(input.platforms)].filter(isPlatform);

  const values = {
    event_id: input.eventId,
    kind: input.kind,
    name: name.slice(0, 200),
    post_id: input.kind === "boost" ? input.postId : null,
    platforms,
    starts_on: input.startsOn,
    ends_on: input.endsOn,
    amount,
    spent,
    status: input.status,
  };
  const supabase = await createClient();
  if (input.id) {
    const { data, error } = await supabase.from("marketing_promotions").update({ ...values, suggested: false }).eq("id", input.id).select("id");
    if (error) return { error: SAVE_FAILED };
    if (!data?.length) return { error: "That promotion wasn't found. It may have been deleted." };
  } else {
    const { error } = await supabase.from("marketing_promotions").insert(values);
    if (error) return { error: SAVE_FAILED };
  }
  revalidate();
  return {};
}

export async function deletePromotion(id: string): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in first." };
  if (!UUID.test(id)) return { error: "That promotion wasn't found." };
  const supabase = await createClient();
  const { error } = await supabase.from("marketing_promotions").delete().eq("id", id);
  if (error) return { error: "That wasn't deleted. Please try again." };
  revalidate();
  return {};
}

/** Saves the suggested plan for an event, worked out again here so it matches the budget now. */
export async function applySuggestedPromotions(eventId: string): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in first." };
  if (!UUID.test(eventId)) return { error: "That event wasn't found." };
  const timeline = await getPromotionTimeline(new Date(), eventId).catch(() => null);
  const event = timeline?.events[0];
  if (!event) return { error: "That event isn't published and upcoming." };
  if (event.promotions.length) return { error: "This event already has a plan. Edit it on the timeline." };
  if (!event.suggestions.length) return { error: "There's no ad budget to plan with. Add an Ad spend cost on the event's Budget & Marketing tab." };
  const supabase = await createClient();
  const { error } = await supabase.from("marketing_promotions").insert(
    event.suggestions.map((s) => ({
      event_id: eventId,
      kind: s.kind,
      name: s.name,
      post_id: s.postId,
      platforms: s.platforms,
      starts_on: s.startsOn,
      ends_on: s.endsOn,
      amount: s.amount,
      suggested: true,
    })),
  );
  if (error) return { error: SAVE_FAILED };
  revalidate();
  return {};
}

export type EventPostInput = {
  eventId: string;
  /** Set to change a post the event already has; null to plan a new one. */
  postId?: string | null;
  /** "28", "14", "7", "1" days before the event, or "custom" for a set date. */
  timing: string;
  date: string;
  time: string;
  topic: string;
  channelIds: string[];
};

const TIMINGS: Record<string, number> = { "28": 28, "14": 14, "7": 7, "1": 1 };
const TIMING_WORDS: Record<number, string> = { 28: "4 weeks before", 14: "2 weeks before", 7: "1 week before", 1: "1 day before" };
/** The most social posts one event can have, counting the automatic requests. */
const MAX_EVENT_POSTS = 3;

/**
 * Plans or changes one of an event's social posts: what it covers, where it goes and when,
 * relative to the event (it moves if the event does) or on a set date. New posts start as
 * Requested, so they appear in Social and the Planner to be written and approved. An event
 * has at most three posts, and one per timing.
 */
export async function saveEventPost(input: EventPostInput): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in first." };
  if (!UUID.test(input.eventId)) return { error: "That event wasn't found." };
  const postId = input.postId ?? null;
  if (postId && !UUID.test(postId)) return { error: "That post wasn't found." };
  const topic = input.topic.trim();
  if (!topic) return { error: "Say what the post should cover." };
  const channelIds = [...new Set(input.channelIds)];
  if (channelIds.some((c) => !UUID.test(c))) return { error: "Choose channels from the list." };
  const time = /^\d{2}:\d{2}$/.test(input.time) ? input.time : "09:00";
  const days = TIMINGS[input.timing] ?? null;
  if (input.timing !== "custom" && days === null) return { error: "Choose when it should go out." };
  if (input.timing === "custom" && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { error: "Pick the date it should go out." };

  const supabase = await createClient();
  const [{ data: event, error: eventError }, { data: siblings, error: postsError }] = await Promise.all([
    supabase.from("events").select("starts_at").eq("id", input.eventId).maybeSingle(),
    supabase.from("social_posts").select("id, status, event_days_before, auto_days_before").eq("event_id", input.eventId),
  ]);
  if (eventError || !event) return { error: "That event wasn't found." };
  if (postsError) return { error: SAVE_FAILED };
  const all = siblings ?? [];
  const current = postId ? all.find((p) => p.id === postId) : null;
  if (postId && !current) return { error: "That post wasn't found. It may have been deleted." };
  const others = all.filter((p) => p.id !== postId);
  if (!postId && others.length >= MAX_EVENT_POSTS) return { error: "This event already has three posts, the most it can have. Change or remove one of those instead." };
  if (days !== null && others.some((p) => (p.event_days_before ?? p.auto_days_before) === days))
    return { error: `There's already a post ${TIMING_WORDS[days]}. Pick another time, or change that one.` };

  let day = input.date;
  if (days !== null) {
    const d = new Date(`${calgaryDateKey(event.starts_at)}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - days);
    day = d.toISOString().slice(0, 10);
  }
  let scheduledAt: string;
  try {
    scheduledAt = fromDateTimeInput(`${day}T${time}`);
  } catch {
    return { error: "Check the date and time." };
  }

  let id = postId;
  if (current) {
    const { data: links, error: linksError } = await supabase.from("social_post_channels").select("channel_id").eq("post_id", current.id);
    if (linksError) return { error: SAVE_FAILED };
    const had = (links ?? []).map((l) => l.channel_id);
    const removed = had.filter((c) => !channelIds.includes(c));
    const added = channelIds.filter((c) => !had.includes(c));
    // Changing where an approved post goes needs approving again, like changing its words
    // (the database handles the words).
    const reapprove = current.status === "approved" && (removed.length > 0 || added.length > 0) && user.role !== "admin";
    // Once changed here, an automatic request becomes an ordinary planned post: it keeps its
    // new time when the event moves, and isn't replaced if the event is published again.
    const { error } = await supabase
      .from("social_posts")
      .update({ title: topic.slice(0, 200), scheduled_at: scheduledAt, event_days_before: days, auto_days_before: null, ...(reapprove ? { status: "waiting_approval" } : {}) })
      .eq("id", current.id);
    if (error) return { error: SAVE_FAILED };
    if (removed.length) {
      const { error: e } = await supabase.from("social_post_channels").delete().eq("post_id", current.id).in("channel_id", removed);
      if (e) return { error: "The post saved, but its channels didn't update. Please try again.", id: current.id };
    }
    if (added.length) {
      const { error: e } = await supabase.from("social_post_channels").insert(added.map((channel_id) => ({ post_id: current.id, channel_id })));
      if (e) return { error: "The post saved, but its channels didn't update. Please try again.", id: current.id };
    }
  } else {
    const { data: post, error } = await supabase
      .from("social_posts")
      .insert({ title: topic.slice(0, 200), caption: "", scheduled_at: scheduledAt, status: "requested", event_id: input.eventId, event_days_before: days })
      .select("id")
      .single();
    if (error || !post) return { error: SAVE_FAILED };
    id = post.id;
    if (channelIds.length) {
      const { error: linkError } = await supabase.from("social_post_channels").insert(channelIds.map((channel_id) => ({ post_id: post.id, channel_id })));
      if (linkError) return { error: "The post was planned, but its channels didn't save. Add them when you write it.", id: post.id };
    }
  }
  revalidate();
  revalidatePath(`/events/${input.eventId}`);
  return { id: id! };
}
