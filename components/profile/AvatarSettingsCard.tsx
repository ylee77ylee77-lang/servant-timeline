"use client";

import { useMemo, useState } from "react";
import {
  ChevronLeft,
  Loader2,
  Save,
  Sparkles,
} from "lucide-react";
import { AvatarEditor } from "@/components/profile/AvatarEditor";
import { AvatarDisplayModeSelector, AvatarNameColorPicker } from "@/components/profile/AvatarControls";
import { AvatarIconPicker } from "@/components/profile/AvatarIconPicker";
import { SystemAvatar } from "@/components/profile/SystemAvatar";
import { SettingsAccordionCard } from "@/components/profile/SettingsAccordionCard";
import { useAuth } from "@/components/auth/AuthProvider";
import {
  getDefaultAvatarConfig,
  isAvatarPersonalized,
  normalizeAvatarConfig,
  AVATAR_DISPLAY_LABELS,
  type AvatarDisplayMode,
  type AvatarConfig,
  type AvatarStyle,
} from "@/lib/profile/avatar";

export function AvatarSettingsCard({
  accessToken,
  displayName,
  expanded,
  onToggle,
}: {
  accessToken: string;
  displayName?: string | null;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { avatarConfig: initialAvatar, updateAvatarConfig } = useAuth();
  // The authenticated profile already contains the saved avatar. Reuse it
  // immediately instead of blocking the settings card on another API request.
  const [avatar, setAvatar] = useState<AvatarConfig>(() => initialAvatar);
  const [savedAvatar, setSavedAvatar] = useState<AvatarConfig>(() => initialAvatar);
  const [rebuilding, setRebuilding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [messageIsError, setMessageIsError] = useState(false);

  const personalized = useMemo(() => isAvatarPersonalized(avatar), [avatar]);
  // One local draft powers instant preview. Network writes occur only when
  // the volunteer explicitly saves, never on each icon or color tap.
  const visibleAvatar = avatar;
  const headingAvatar = visibleAvatar;
  const avatarDirty = JSON.stringify(normalizeAvatarConfig(avatar))
    !== JSON.stringify(normalizeAvatarConfig(savedAvatar));
  const choosingBase = !personalized || rebuilding;
  const canSave = avatar.displayMode !== "custom" || !choosingBase;

  const save = async (nextConfig: AvatarConfig) => {
    if (saving || !canSave) return;
    setSaving(true);
    setMessage("");
    setMessageIsError(false);
    try {
      const response = await fetch("/api/profile/avatar", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ avatarConfig: nextConfig }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || "儲存大頭貼失敗。");
      const next = normalizeAvatarConfig(data.avatarConfig);
      setAvatar(next);
      setSavedAvatar(next);
      setRebuilding(false);
      updateAvatarConfig(next);
      setMessage("大頭貼已儲存，之後可隨時再修改。");
    } catch (error) {
      setMessageIsError(true);
      setMessage(error instanceof Error ? error.message : "儲存大頭貼失敗。");
    } finally {
      setSaving(false);
    }
  };

  const changeDisplayMode = (mode: AvatarDisplayMode) => {
    if (saving) return;
    setAvatar((current) => ({ ...current, displayMode: mode }));
    setRebuilding(false);
    setMessage("");
    setMessageIsError(false);
  };

  const changeAvatar = (next: AvatarConfig) => {
    if (saving) return;
    setAvatar(next);
    setMessage("");
    setMessageIsError(false);
  };

  const discardDisplayChanges = () => {
    if (saving) return;
    setAvatar(savedAvatar);
    setRebuilding(false);
    setMessage("");
    setMessageIsError(false);
  };

  const chooseManualBase = (style: Extract<AvatarStyle, "masculine" | "feminine">) => {
    if (saving) return;
    setAvatar((current) => ({
      ...getDefaultAvatarConfig(style),
      // The other two display modes retain their preferences.
      displayMode: "custom",
      iconType: current.iconType,
      iconTone: current.iconTone,
      ...(current.nameColor ? { nameColor: current.nameColor } : {}),
    }));
    setRebuilding(false);
    setMessage("");
    setMessageIsError(false);
  };

  return (
    <SettingsAccordionCard
      panelId="avatar-settings-panel"
      title="大頭貼"
      summary={`${avatarDirty ? "尚未儲存・" : ""}${AVATAR_DISPLAY_LABELS[headingAvatar.displayMode]}`}
      icon={<SystemAvatar config={headingAvatar} displayName={displayName} size={expanded ? 80 : 52} />}
      expanded={expanded}
      onToggle={onToggle}
      stickyHeader
    >
      <AvatarDisplayModeSelector
        value={visibleAvatar.displayMode}
        onChange={changeDisplayMode}
        disabled={saving}
      />

      {visibleAvatar.displayMode === "default" && (
        <AvatarIconPicker value={visibleAvatar} onChange={changeAvatar} disabled={saving} />
      )}

      {visibleAvatar.displayMode === "name" && (
        <AvatarNameColorPicker value={visibleAvatar} onChange={changeAvatar} disabled={saving} />
      )}

      {visibleAvatar.displayMode === "custom" && (
        <fieldset aria-label="大頭貼設定" disabled={saving} className="mt-4 min-w-0">
          {choosingBase ? (
            <>
              {rebuilding && (
                <button
                  type="button"
                  onClick={() => setRebuilding(false)}
                  className="mb-4 flex items-center gap-1 text-sm font-black text-[#6D55A3]"
                >
                  <ChevronLeft className="h-4 w-4" />
                  返回
                </button>
              )}
              <h3 className="text-lg font-black text-[#1F2937]">選擇角色</h3>
              <p className="mt-1 text-xs font-medium leading-5 text-[#7B7B74]">
                這只是起始模板，後面所有特徵都還能再修改。
              </p>
              <div className="mt-5 grid grid-cols-2 gap-3">
                {([
                  ["masculine", "男生"],
                  ["feminine", "女生"],
                ] as const).map(([style, label]) => (
                  <button
                    key={style}
                    type="button"
                    onClick={() => chooseManualBase(style)}
                    className="min-h-11 rounded-xl border border-[#E6EAF0] bg-white px-3 py-2 text-center text-sm font-bold text-[#1F2937] transition hover:border-[#6D55A3]/40 hover:bg-[#F8F5FF]"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <AvatarEditor value={avatar} onChange={changeAvatar} showPreview={false} />
              <button
                type="button"
                onClick={() => {
                  setMessage("");
                  setMessageIsError(false);
                  setRebuilding(true);
                }}
                className="mt-3 flex min-h-11 items-center gap-2 px-1 text-sm font-bold text-[#6D55A3] disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" />
                重新建立
              </button>
            </>
          )}
        </fieldset>
      )}

      <div className="mt-5 flex flex-col gap-2">
        <button
          type="button"
          onClick={() => void save(avatar)}
          disabled={saving || !canSave}
          className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[#6D55A3] px-4 py-3 text-sm font-black text-white disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          {saving ? "儲存中" : "儲存"}
        </button>
        {(avatarDirty || rebuilding) && (
          <button
            type="button"
            onClick={discardDisplayChanges}
            disabled={saving}
            className="min-h-10 w-full rounded-xl border border-[#E6EAF0] px-4 text-sm font-bold text-[#6D55A3] disabled:opacity-50"
          >
            取消變更
          </button>
        )}
      </div>

      {message && (
        <p
          role="status"
          className={`mt-4 text-xs font-bold leading-5 ${messageIsError ? "text-[#D73A49]" : "text-[#008A7A]"}`}
        >
          {message}
        </p>
      )}
    </SettingsAccordionCard>
  );
}
