/**
 * GetOnAirStrip — the first-run path, stated in three steps.
 *
 * A new user lands in the studio and sees a stage, a sidebar of panels and a
 * Go Live button. Nothing tells them the order things have to happen in, and
 * the usual failure is pressing Go Live with no source or no destination and
 * getting an error they cannot act on.
 *
 * This strip reads the real studio state and shows which of the three steps
 * are already done, so it doubles as a status line rather than a tutorial.
 * It disappears once the user is live, or when dismissed.
 */
import { useEffect, useState, type FC } from 'react';
import { Check, Radio, X } from 'lucide-react';

const DISMISS_KEY = 'chatscream.studio.getOnAir.dismissed';

export interface GetOnAirStripProps {
  hasSource: boolean;
  hasDestination: boolean;
  isLive: boolean;
  onGoLive: () => void;
  onPickSource?: () => void;
  onPickDestination?: () => void;
}

interface StepProps {
  index: number;
  label: string;
  detail: string;
  done: boolean;
  onClick?: () => void;
}

const Step: FC<StepProps> = ({ index, label, detail, done, onClick }) => {
  const body = (
    <>
      <span
        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
          done ? 'bg-green-500 text-black' : 'bg-gray-700 text-gray-200'
        }`}
        aria-hidden="true"
      >
        {done ? <Check size={11} strokeWidth={3} /> : index}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[11px] font-semibold text-white">{label}</span>
        <span className="block truncate text-[10px] text-gray-400">{detail}</span>
      </span>
    </>
  );

  const shell = `flex flex-1 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
    done ? 'bg-green-500/10' : 'bg-dark-950/60'
  }`;

  // Only a step that can do something is a button. The rest are status, and
  // announcing them as buttons sends screen readers to controls that do nothing.
  if (!onClick) {
    return <div className={shell}>{body}</div>;
  }

  return (
    <button type="button" onClick={onClick} className={`${shell} hover:bg-dark-900`}>
      {body}
    </button>
  );
};

export const GetOnAirStrip: FC<GetOnAirStripProps> = ({
  hasSource,
  hasDestination,
  isLive,
  onGoLive,
  onPickSource,
  onPickDestination,
}) => {
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(DISMISS_KEY) === '1');
    } catch {
      setDismissed(false);
    }
  }, []);

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // Storage being unavailable only costs us the memory of the dismissal.
    }
  };

  // Once the show is on air the strip has nothing left to teach.
  if (dismissed || isLive) return null;

  const done = [hasSource, hasDestination, false].filter(Boolean).length;

  return (
    <section
      aria-label="Getting on air"
      className="flex items-center gap-2 rounded-xl border border-gray-800 bg-dark-900/60 p-2"
    >
      <div className="hidden shrink-0 pl-1 pr-2 sm:block">
        <p className="text-[10px] font-bold uppercase tracking-wide text-gray-400">To go live</p>
        <p className="text-[10px] text-gray-500">
          {done} of 3 done
        </p>
      </div>
      <Step
        index={1}
        label="Add a source"
        detail={hasSource ? 'Camera, screen or media ready' : 'Camera, screen or a file'}
        done={hasSource}
        onClick={onPickSource}
      />
      <Step
        index={2}
        label="Choose where it goes"
        detail={hasDestination ? 'Destination saved' : 'YouTube, Twitch, custom RTMP'}
        done={hasDestination}
        onClick={onPickDestination}
      />
      <Step
        index={3}
        label="Go live"
        detail={hasSource && hasDestination ? 'Ready when you are' : 'Finish the steps above'}
        done={false}
      />
      <button
        type="button"
        onClick={onGoLive}
        className="flex shrink-0 items-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-xs font-bold text-white hover:bg-red-500"
      >
        <Radio size={13} />
        Go Live
      </button>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss the getting started guide"
        className="shrink-0 rounded-md p-1 text-gray-500 hover:bg-dark-900 hover:text-gray-300"
      >
        <X size={14} />
      </button>
    </section>
  );
};

export default GetOnAirStrip;
