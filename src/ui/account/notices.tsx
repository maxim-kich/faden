// What the writer has to be told about their recovery key, in the window of the
// account.
import type { ComponentProps } from "react";
import { AccountStep } from "./AccountFrame";
import { openAddThisDevice } from "./accounts";

type Notice = {
  close: () => void;
  /** It opens by itself. */
  unasked?: boolean;
};

/** They open by themselves, or where something was just pressed: what they say
 *  has to be read. */
const Step = (props: ComponentProps<typeof AccountStep>) => (
  <AccountStep readFirst {...props} />
);

export const FirstKeyWorks = ({ close, unasked }: Notice) => (
  <Step
    title="Your recovery key works"
    close={close}
    main={["OK", close]}
    unasked={unasked}
  >
    <p>Our server has confirmed it. Keep it where only you can find it.</p>
  </Step>
);

export const NewKeyWorks = ({
  number,
  close,
  unasked,
}: Notice & { number: number }) => (
  <Step
    title="Your new recovery key works"
    close={close}
    main={["OK", close]}
    unasked={unasked}
  >
    <p>
      It is key number {number}. Key number {number - 1} no longer works in
      Faden. Destroy it.
    </p>
  </Step>
);

/** Another device made one meanwhile. No numbers: both made, say, number 3, and
 *  one of them works. */
export const NewerKey = ({ close, unasked }: Notice) => (
  <Step
    title="There is a newer key"
    close={close}
    main={["OK", close]}
    unasked={unasked}
  >
    <p>Another device made a new recovery key in the meantime. Use that one.</p>
    <p>The key you saved on this device isn’t valid. Destroy it.</p>
  </Step>
);

/** Not another device: this browser did, before an older one was typed. */
export const OwnNewerKey = ({
  number,
  close,
  plain,
}: Notice & { number: number; plain?: boolean }) => (
  <Step
    title="You already have a newer key"
    close={close}
    main={["OK", close]}
    plain={plain}
  >
    <p>
      You made it on this device, and it works. It is key number {number}. Keep
      it.
    </p>
    <p>The key you just typed no longer works. Destroy it.</p>
  </Step>
);

/** Another device made the first keys meanwhile. */
export const AlreadySetUp = ({ close, unasked }: Notice) => (
  <Step
    title="Already set up"
    close={close}
    quiet={["Not now", close]}
    main={[
      "Add this device",
      () => {
        close();
        openAddThisDevice();
      },
    ]}
    unasked={unasked}
  >
    <p>Your account was set up on another device in the meantime.</p>
    <p>
      The key you saved on this device isn’t valid. Use the one from your other
      device.
    </p>
  </Step>
);

export const KeysUnsure = ({
  close,
  unasked,
  photo,
}: Notice & { photo?: boolean }) => (
  <Step
    title="The keys don’t fit together"
    close={close}
    main={["OK", close]}
    unasked={unasked}
    photo={photo}
  >
    <p>
      The keys on this device and on our server don’t fit together. Nothing more
      is sent, and your recovery key may not work.
    </p>
    <p>
      Don’t sign out any of your devices, and keep every recovery key you have.
      Your writing is safe on this device.
    </p>
  </Step>
);
