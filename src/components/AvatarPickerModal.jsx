import React, { useState } from 'react';
import { X, Check, Sparkles } from 'lucide-react';
import { AVATAR_PRESETS } from '../data/tajData';
import { useModalScrollLock } from '../utils/scrollLock';

export function AvatarPickerModal({
  open,
  currentAvatar,
  currentGender,
  onSelectAvatar,
  onClose,
}) {
  const [genderTab, setGenderTab] = useState(currentGender || 'male');
  const [draftAvatar, setDraftAvatar] = useState(currentAvatar);
  useModalScrollLock(open);

  if (!open) return null;

  const list = AVATAR_PRESETS[genderTab] || AVATAR_PRESETS.male;

  return (
    <div
      data-scroll-lock-overlay="open"
      role="dialog"
      aria-modal="true"
      className="taj-modal-backdrop fixed inset-0 z-50 bg-[#180B10]/58 backdrop-blur-[3px] flex items-end md:items-center justify-center md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full md:max-w-[460px] bg-[var(--taj-bg)] rounded-t-[28px] md:rounded-[28px] overflow-hidden shadow-2xl animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="md:hidden pt-2.5 flex justify-center">
          <span className="w-10 h-1 rounded-full bg-[var(--taj-border)]" />
        </div>

        <div className="px-5 pt-3 pb-2 flex items-start justify-between">
          <div>
            <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider text-[var(--taj-coral)]">
              <Sparkles className="w-3 h-3" /> Character Profile
            </span>
            <h3 className="text-[19px] font-extrabold text-[var(--taj-ink)] mt-0.5">
              Choose Your Avatar ✨
            </h3>
            <p className="text-[11.5px] text-[var(--taj-ink-muted)]">
              Select your foodie character &amp; profile badge
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close avatar picker"
            className="w-8 h-8 rounded-full taj-pill flex items-center justify-center text-[var(--taj-ink)] cursor-pointer"
          >
            <X className="w-4 h-4 stroke-[2.4]" />
          </button>
        </div>

        <div className="px-5 py-2">
          <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-[var(--taj-surface-soft)]">
            {[
              { id: 'female', label: 'Female', emoji: '👩' },
              { id: 'male', label: 'Male', emoji: '👨' },
            ].map((tab) => {
              const active = genderTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setGenderTab(tab.id)}
                  className={`py-2 rounded-xl text-[12px] font-extrabold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                    active
                      ? 'bg-[var(--taj-surface)] text-[var(--taj-pine)] shadow-sm'
                      : 'text-[var(--taj-ink-muted)]'
                  }`}
                >
                  <span>{tab.emoji}</span>
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="px-5 py-3 grid grid-cols-2 gap-2.5">
          {list.map((av) => {
            const selected = draftAvatar?.id === av.id;
            return (
              <button
                key={av.id}
                type="button"
                onClick={() => setDraftAvatar(av)}
                className={`p-3 rounded-[20px] border text-center flex flex-col items-center gap-1.5 transition cursor-pointer relative ${
                  selected
                    ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)] shadow-sm'
                    : 'bg-[var(--taj-surface)] border-[var(--taj-border)]'
                }`}
              >
                {selected && (
                  <span className="absolute top-2 right-2 w-5 h-5 rounded-full bg-[var(--taj-pine)] text-white flex items-center justify-center">
                    <Check className="w-3 h-3 stroke-[3]" />
                  </span>
                )}
                <div
                  className="w-14 h-14 rounded-full flex items-center justify-center text-[30px] shadow-inner border-2 border-white"
                  style={{ backgroundColor: av.bg }}
                >
                  {av.emoji}
                </div>
                <p className="text-[12px] font-extrabold text-[var(--taj-ink)] leading-tight">
                  {av.label}
                </p>
                <span className="text-[9.5px] font-bold px-2 py-0.5 rounded-full bg-[var(--taj-bg)] text-[var(--taj-ink-muted)]">
                  {av.badge}
                </span>
              </button>
            );
          })}
        </div>

        <div className="px-5 py-4 bg-[var(--taj-surface)] border-t border-[var(--taj-border)]">
          <button
            type="button"
            onClick={() => {
              onSelectAvatar(draftAvatar, genderTab);
              onClose();
            }}
            className="w-full py-3 rounded-full bg-[var(--taj-pine)] hover:bg-[var(--taj-pine-hover)] text-white text-[13px] font-extrabold flex items-center justify-center gap-1.5 shadow-md cursor-pointer"
          >
            <span>Apply Avatar</span>
            <Check className="w-4 h-4 stroke-[2.6]" />
          </button>
        </div>
      </div>
    </div>
  );
}
