"use client";

import type { RealtimeEvent } from "@holderflow/types";
import { Button, cn } from "@holderflow/ui-igloo";
import { Bell, BellOff, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { MAX_FOLLOWED, readWatchlist, useWatchlist } from "@/lib/watchlist";

/** Follow or unfollow a coin. The list is kept in this browser (see lib/watchlist). */
export function StarButton({ mint, name, variant = "icon", className }: { mint: string; name: string; variant?: "icon" | "button"; className?: string }) {
  const watch = useWatchlist();
  const on = watch.has(mint);
  const blocked = !on && watch.full;
  const label = on ? `Remove ${name} from My Village` : blocked ? `My Village holds ${MAX_FOLLOWED} coins at most. Remove one to add ${name}.` : `Add ${name} to My Village`;
  if (variant === "button") {
    return (
      <Button variant="secondary" size="sm" aria-pressed={on} disabled={blocked} title={label} onClick={() => watch.toggle(mint)} className={className}>
        <Star className={cn("size-3.5", on && "fill-current text-flow")} aria-hidden />
        {on ? "Following" : "Follow"}
      </Button>
    );
  }
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      disabled={blocked}
      onClick={() => watch.toggle(mint)}
      className={cn("grid size-10 place-items-center rounded-full text-muted hover:bg-sky-dim hover:text-sky disabled:opacity-40", on && "text-flow", className)}
    >
      <Star className={cn("size-5", on && "fill-current")} aria-hidden />
    </button>
  );
}

type Permission = NotificationPermission | "unsupported";
const permissionNow = (): Permission => (typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported");

/**
 * Turns notifications for followed coins on or off. The browser's permission question is asked
 * only when the visitor presses the button. A notification is raised by the open page itself
 * (see notifyBlock), so it arrives only while the site is open in a tab.
 */
export function NotifyToggle() {
  const watch = useWatchlist();
  const [permission, setPermission] = useState<Permission>("default");
  useEffect(() => setPermission(permissionNow()), []);
  const on = watch.notify && permission === "granted";
  const press = async () => {
    if (on) return watch.setNotify(false);
    let now = permissionNow();
    if (now === "default") now = await Notification.requestPermission();
    setPermission(now);
    if (now === "granted") watch.setNotify(true);
  };
  return (
    <div className="rounded-[22px] border-2 border-line bg-surface p-5">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant={on ? "secondary" : undefined} disabled={permission === "unsupported" || permission === "denied"} aria-pressed={on} onClick={() => void press()}>
          {on ? <BellOff className="size-4" aria-hidden /> : <Bell className="size-4" aria-hidden />}
          {on ? "Turn notifications off" : "Notify me about new blocks"}
        </Button>
        <span className="text-sm font-semibold" role="status">
          {on ? "Notifications are on." : permission === "denied" ? "Blocked in this browser." : permission === "unsupported" ? "Not available in this browser." : "Notifications are off."}
        </span>
      </div>
      <p className="mt-3 text-sm text-muted">
        {permission === "denied"
          ? "This browser has notifications blocked for this site. Allow them in the browser's settings for this site, then press the button again."
          : permission === "unsupported"
            ? "This browser cannot show notifications from a web page."
            : "You get a notification when a coin in My Village builds a block. It works while this site is open in a tab, on a computer. Most phone browsers do not allow it. Your list stays in this browser and is not sent to us."}
      </p>
    </div>
  );
}

/**
 * Raises a browser notification when a followed coin has built a block and burned. Called for
 * every live event; does nothing unless the visitor turned notifications on and the browser allows them.
 */
export function notifyBlock(event: RealtimeEvent): void {
  if (event.type !== "burn.confirmed" || !event.mint) return;
  if (permissionNow() !== "granted") return;
  const watch = readWatchlist();
  if (!watch.notify || !watch.mints.includes(event.mint) || watch.muted.includes(event.mint)) return;
  // The stream replays what a reconnecting tab missed. Old news is not announced as new.
  if (Date.now() - new Date(event.at).getTime() > 5 * 60_000) return;
  const round = event.data?.round;
  const name = event.symbol ? `$${event.symbol}` : "A coin you follow";
  const mint = event.mint;
  try {
    const notification = new Notification(`${name} built block${typeof round === "number" ? ` #${round}` : ""}`, {
      body: event.data?.decision === "FRACTURE" ? "Fractured: half of the new block was burned, the other half stays locked in the vault." : "Sealed: the vault burned everything it held.",
      // One notification per block, however many tabs of the site are open.
      tag: `igloo-block-${mint}-${typeof round === "number" ? round : event.seq}`,
      icon: "/icon.svg",
    });
    notification.onclick = () => {
      window.focus();
      window.location.assign(`/coin/${mint}`);
      notification.close();
    };
  } catch {
    /* some phone browsers only allow notifications from a service worker */
  }
}
