// What the writer has to be told about their recovery key, in the window of the
// account.
import { AccountStep } from "./AccountFrame";
import { openAddThisDevice } from "./accounts";

type Notice = {
  close: () => void;
  /** It opens by itself. */
  unasked?: boolean;
};

export const FirstKeyWorks = ({ close, unasked }: Notice) => (
  <AccountStep
    title="Your recovery key works"
    close={close}
    main={["OK", close]}
    unasked={unasked}
  >
    <p>Our server has confirmed it. Keep it where only you can find it.</p>
  </AccountStep>
);

export const NewKeyWorks = ({ close, unasked }: Notice) => (
  <AccountStep
    title="Your new recovery key works"
    close={close}
    main={["OK", close]}
    unasked={unasked}
  >
    <p>The one before no longer works in Faden. Destroy it.</p>
  </AccountStep>
);

/** Another device made one meanwhile. */
export const NewerKey = ({ close, unasked }: Notice) => (
  <AccountStep
    title="There is a newer key"
    close={close}
    main={["OK", close]}
    unasked={unasked}
  >
    <p>Another device made a new recovery key in the meantime. Use that one.</p>
    <p>The key you saved on this device isn’t valid. Destroy it.</p>
  </AccountStep>
);

/** Another device made the first keys meanwhile. */
export const AlreadySetUp = ({ close, unasked }: Notice) => (
  <AccountStep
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
  </AccountStep>
);

export const KeysUnsure = ({ close, unasked }: Notice) => (
  <AccountStep
    title="The keys don’t fit together"
    close={close}
    main={["OK", close]}
    unasked={unasked}
  >
    <p>
      The keys on this device and on our server don’t fit together. Nothing more
      is sent, and your recovery key may not work.
    </p>
    <p>
      Don’t sign out any of your devices, and keep every recovery key you have.
      Your writing is safe on this device.
    </p>
  </AccountStep>
);
