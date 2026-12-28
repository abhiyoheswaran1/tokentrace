"use client";

import { useCallback, useEffect, useState } from "react";
import { SETTINGS_SECTION_IDS, type SettingsSectionId } from "@/components/settings/section-nav";

export function useSettingsScroll({
  lazySectionCount,
  scrollToElement
}: {
  lazySectionCount: number;
  scrollToElement: (id: SettingsSectionId) => void;
}) {
  const [eagerSections, setEagerSections] = useState(false);
  const [mountedLazyCount, setMountedLazyCount] = useState(0);
  const [pendingScrollTarget, setPendingScrollTarget] = useState<SettingsSectionId | null>(null);

  const handleLazySectionMounted = useCallback(() => {
    setMountedLazyCount((count) => count + 1);
  }, []);

  const handleSelectSection = useCallback((id: SettingsSectionId) => {
    setEagerSections(true);
    setPendingScrollTarget(id);
  }, []);

  useEffect(() => {
    function syncHashTarget() {
      const id = window.location.hash.slice(1) as SettingsSectionId;
      if (!SETTINGS_SECTION_IDS.includes(id)) return;
      setEagerSections(true);
      setPendingScrollTarget(id);
    }

    syncHashTarget();
    window.addEventListener("hashchange", syncHashTarget);
    return () => window.removeEventListener("hashchange", syncHashTarget);
  }, []);

  useEffect(() => {
    if (!pendingScrollTarget || mountedLazyCount < lazySectionCount) return undefined;
    let raf1 = 0;
    let raf2 = 0;
    const targetId = pendingScrollTarget;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        scrollToElement(targetId);
        setPendingScrollTarget((current) => (current === targetId ? null : current));
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [lazySectionCount, mountedLazyCount, pendingScrollTarget, scrollToElement]);

  return {
    eagerSections,
    handleLazySectionMounted,
    handleSelectSection
  };
}
