"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { setPostStatus } from "@/app/actions/marketing";
import { setMarketingItemStatus } from "@/app/actions/marketing-items";
import { buttonClass } from "@/components/ui/button";
import { useFeedback } from "@/components/ui/feedback";

/** Marks a marketing item or social post Done, right from a list. */
export function MarkDoneButton({ kind, id, title }: { kind: "item" | "post"; id: string; title: string }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      aria-label={`Mark ${title} done`}
      onClick={() =>
        start(async () => {
          const save = kind === "post" ? setPostStatus(id, "done") : setMarketingItemStatus(id, "done");
          const result: { error?: string } = await save.catch(() => ({ error: "That didn't save. Please try again." }));
          if (result.error) return toast(result.error, "error");
          toast(`${title} marked done`);
          router.refresh();
        })
      }
      className={`${buttonClass("secondary", "sm")} whitespace-nowrap`}
    >
      <Check aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2.25} />
      {pending ? "Saving..." : "Mark done"}
    </button>
  );
}
