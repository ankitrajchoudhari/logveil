import { Fragment, useState } from 'react';
import type { Masker } from '../core/mask';

const TOKEN = /(\[[A-Z_]+_\d+\]|<\*>)/g;

function readable(placeholder: string): string {
  return placeholder.slice(1, -1).replace(/_(\d+)$/, ' $1').replace(/_/g, ' ').toLowerCase();
}

interface Props {
  text: string;
  masker?: Masker | null;
  /**
   * local: masked values can be revealed by clicking (this side never leaves the device).
   * outgoing: shows exactly what the cloud sees.
   * restored: placeholders are swapped for real values, marked as restored.
   */
  mode: 'local' | 'outgoing' | 'restored';
}

/** Renders text with masked values drawn as solid bars instead of brackets. */
export function MaskedText({ text, masker, mode }: Props) {
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set());
  const parts = text.split(TOKEN);

  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;

        if (part === '<*>') {
          // The outgoing view must show exactly what is sent, character for character.
          if (mode === 'outgoing') {
            return (
              <span key={i} className="var var-out" title="A removed variable">
                {part}
              </span>
            );
          }
          return (
            <span key={i} className="var" title="Variable removed before sending">
              ···
            </span>
          );
        }

        const info = masker?.infoOf(part);
        const value = masker?.valueOf(part);

        if (mode === 'outgoing') {
          return (
            <span key={i} className="ph ph-out" title={info ? `${info.label}, value kept on your machine` : undefined}>
              {part}
            </span>
          );
        }

        if (mode === 'restored' && value !== undefined) {
          return (
            <span key={i} className="restored" title={`${part}, restored on this screen only`}>
              {value}
            </span>
          );
        }

        const isOpen = revealed.has(part) && value !== undefined;
        return (
          <button
            key={i}
            type="button"
            className={isOpen ? 'ph ph-open' : 'ph'}
            title={info ? `${info.label}. Click to ${isOpen ? 'hide' : 'show'} it here.` : part}
            aria-label={isOpen ? `${info?.label ?? 'Hidden value'}: ${value}` : `Hidden ${info?.label ?? 'value'}`}
            onClick={() =>
              setRevealed((prev) => {
                const next = new Set(prev);
                if (next.has(part)) next.delete(part);
                else next.add(part);
                return next;
              })
            }
          >
            {isOpen ? value : readable(part)}
          </button>
        );
      })}
    </>
  );
}
