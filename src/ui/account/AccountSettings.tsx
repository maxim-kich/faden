// The section "Account" in Settings. Loads on demand (accounts.tsx).
import { Fragment, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { fullName } from "../../core/waitlist";
import { checkNow } from "../../platform/account/watch";
import { SettingsRow, SettingsSection } from "../../settings/SettingsLayout";
import {
  act,
  openDelete,
  openDevices,
  openForget,
  openNewKey,
  openSignOut,
} from "./accounts";
import { stateOf, whyLeft } from "./states";
import { Switch } from "@/components/ui/switch";
import { answerSync } from "../../syncNews";
import { useNews, useRound, useStanding, useWho } from "./who";
import { calmRed } from "../calmRed";
import { FAILED, UNTITLED } from "./words";

export default function AccountSettings() {
  const who = useWho();
  const standing = useStanding();
  const news = useNews();
  const sync = news?.standing;
  const round = useRound();
  const [failed, setFailed] = useState(false);
  const signedIn = !!who && !who.signedOut;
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
    <SettingsSection
      title={who.name ? fullName(who.name) : who.email}
      description={who.name && who.email}
      className="account-settings"
    >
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
            control={button("Show devices", openDevices)}
          />
          {who.number && (
            <SettingsRow
              title="Recovery key"
              description={`Key number ${who.number}`}
              control={button("Make a new one", openNewKey)}
            />
          )}
          <div className="mt-2.5 flex flex-wrap gap-2 border-t pt-4">
            {button("Sign out", openSignOut)}
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className={calmRed}
              onClick={openDelete}
            >
              Delete account
            </Button>
          </div>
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
