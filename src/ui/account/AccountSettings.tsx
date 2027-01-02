// The section "Account" in Settings. Loads on demand (accounts.tsx).
import { Fragment, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { inOrder } from "../../core/account/devices";
import { listDevices } from "../../platform/account/account";
import { checkNow } from "../../platform/account/watch";
import { SettingsRow, SettingsSection } from "../../settings/SettingsLayout";
import {
  act,
  openDelete,
  openDevices,
  openForget,
  openNewKey,
  openSignOut,
  useWindowOpen,
} from "./accounts";
import { stateOf, whyLeft } from "./states";
import { Switch } from "@/components/ui/switch";
import { answerSync } from "../../syncNews";
import { useNews, useRound, useStanding, useWho } from "./who";
import { FAILED, UNTITLED } from "./words";

export default function AccountSettings() {
  const who = useWho();
  const standing = useStanding();
  const news = useNews();
  const sync = news?.standing;
  const round = useRound();
  const [failed, setFailed] = useState(false);
  const covered = useWindowOpen();
  const [names, setNames] = useState("");
  const signedIn = !!who && !who.signedOut;
  useEffect(() => {
    // Again once a window is closed: it may have signed one out.
    if (!signedIn || covered) return;
    let shown = true;
    void listDevices().then((found) => {
      if (shown && found.is === "ok")
        setNames(
          inOrder(found.devices)
            .map(({ name }) => name)
            .join(" and "),
        );
    });
    return () => void (shown = false);
  }, [signedIn, covered]);
  // Another device may have made a newer recovery key since.
  useEffect(() => {
    if (signedIn) void checkNow();
  }, [signedIn]);
  if (!who) return null;
  const state = stateOf(who, standing, news, round);
  const isOn = sync?.is !== "off";
  // The switch is right below.
  const action =
    state?.action?.does === "switch-on" ? undefined : state?.action;
  const turn = async () => {
    setFailed(false);
    await (isOn ? answerSync.switchOff() : answerSync.switchOn()).catch(() =>
      setFailed(true),
    );
  };
  const button = (name: string, does: () => void) => (
    <Button type="button" variant="outline" size="sm" onClick={does}>
      {name}
    </Button>
  );
  return (
    <SettingsSection title={who.email} className="account-settings">
      {state && (
        <div className="account-top">
          <span className={state.bad ? "account-state bad" : "account-state"}>
            <b>{state.title}</b>
            <span>{state.line}</span>
          </span>
          {action && (
            <Button
              type="button"
              size="sm"
              onClick={() => act(action, who.email)}
            >
              {action.name}
            </Button>
          )}
        </div>
      )}
      {signedIn ? (
        <>
          {sync && (
            <SettingsRow
              title="Sync"
              description="Keeps your files the same on all your devices. Settings, goals and automatic versions stay on each device. When off, nothing more is sent. What was sent stays on our server, locked."
              control={
                <Switch
                  aria-label="Sync"
                  checked={isOn}
                  onCheckedChange={() => void turn()}
                />
              }
            />
          )}
          {failed && (
            <p className="panel-error" role="alert">
              {FAILED}
            </p>
          )}
          {news?.left && (
            <SettingsRow
              title="Can’t be sent"
              description={news.left.map((file) => {
                const [before, after] = whyLeft(file);
                return (
                  <Fragment key={file.id}>
                    {before}
                    <bdi>{file.title || UNTITLED}</bdi>
                    {after}{" "}
                  </Fragment>
                );
              })}
            />
          )}
          <SettingsRow
            title="Devices"
            // Its line is there before the names are.
            description={names || "\u00a0"}
            control={button("Show devices", openDevices)}
          />
          {who.number && (
            <SettingsRow
              title="Recovery key"
              description={`Key number ${who.number}`}
              control={button("Make a new one", openNewKey)}
            />
          )}
          <SettingsRow
            title="Sign out"
            description="Your writing stays on this device."
            control={button("Sign out", openSignOut)}
          />
          <SettingsRow
            title="Delete account"
            description="Deletes the copy on our server too. Your writing stays on your devices."
            control={button("Delete account", openDelete)}
          />
        </>
      ) : (
        <SettingsRow
          title="Forget on this device"
          description="Removes the account and its keys from this device. Your writing stays here."
          control={button("Forget", () => openForget())}
        />
      )}
    </SettingsSection>
  );
}
