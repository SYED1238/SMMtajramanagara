/**
 * Safe bridge between SMM Taj Web Portals (/waiter & /kitchen-in) and the native Android
 * shell (`window.SMMNative`). All calls safely no-op in regular browsers.
 */

export type NativeAlarmType = 'new_ticket' | 'cancel' | 'food_ready' | 'inventory_alert';

export interface SMMNativeBridge {
  triggerAlarm?: (
    alertId: string,
    title: string,
    body: string,
    type: NativeAlarmType | string,
    loopSound: boolean
  ) => void;
  acknowledgeAlert?: (alertId: string) => void;
  stopAlarm?: () => void;
  updateOngoingStatus?: (activeCount: number, statusText: string) => void;
  setShiftState?: (active: boolean, role: string, baseUrl: string) => void;
  setAuthContext?: (token: string, userId: string) => void;
  requestNotificationPermission?: () => void;
  isNotificationPermissionGranted?: () => boolean;
  vibrate?: (patternType: string) => void;
  isNativeApp?: () => boolean;
}

declare global {
  interface Window {
    SMMNative?: SMMNativeBridge;
    smmOnNativeAlarmStopped?: (alertId?: string) => void;
  }
}

function getBridge(): SMMNativeBridge | null {
  if (typeof window === 'undefined') return null;
  return window.SMMNative ?? null;
}

export function isNativeStaffApp(): boolean {
  const bridge = getBridge();
  if (!bridge) return false;
  try {
    return typeof bridge.isNativeApp === 'function' ? Boolean(bridge.isNativeApp()) : true;
  } catch {
    return true;
  }
}

export function triggerNativeAlarm({
  alertId,
  title,
  body,
  type = 'new_ticket',
  loopSound = true
}: {
  alertId: string;
  title: string;
  body: string;
  type?: NativeAlarmType;
  loopSound?: boolean;
}): void {
  const bridge = getBridge();
  if (!bridge || typeof bridge.triggerAlarm !== 'function') return;
  try {
    bridge.triggerAlarm(String(alertId || ''), String(title || ''), String(body || ''), String(type || 'new_ticket'), Boolean(loopSound));
  } catch {
    // No-op if native bridge call fails
  }
}

export function acknowledgeNativeAlert(alertId: string): void {
  const bridge = getBridge();
  if (!bridge || typeof bridge.acknowledgeAlert !== 'function') return;
  try {
    bridge.acknowledgeAlert(String(alertId || ''));
  } catch {
    // No-op
  }
}

export function stopNativeAlarm(): void {
  const bridge = getBridge();
  if (!bridge || typeof bridge.stopAlarm !== 'function') return;
  try {
    bridge.stopAlarm();
  } catch {
    // No-op
  }
}

export function updateNativeOngoingStatus(activeCount: number, statusText: string): void {
  const bridge = getBridge();
  if (!bridge || typeof bridge.updateOngoingStatus !== 'function') return;
  try {
    bridge.updateOngoingStatus(Math.max(0, Math.round(Number(activeCount) || 0)), String(statusText || ''));
  } catch {
    // No-op
  }
}

export function setNativeShiftState({
  active,
  role,
  baseUrl,
  token = '',
  userId = ''
}: {
  active: boolean;
  role: 'waiter' | 'kitchen-in';
  baseUrl?: string;
  token?: string;
  userId?: string;
}): void {
  const bridge = getBridge();
  if (!bridge) return;
  const resolvedBase = baseUrl || (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '');
  try {
    if (typeof bridge.setAuthContext === 'function') {
      bridge.setAuthContext(active ? String(token || '') : '', active ? String(userId || '') : '');
    }
    if (typeof bridge.setShiftState === 'function') {
      bridge.setShiftState(Boolean(active), String(role || ''), String(resolvedBase || ''));
    }
  } catch {
    // No-op
  }
}

export function requestNativeNotificationPermission(): void {
  const bridge = getBridge();
  if (!bridge || typeof bridge.requestNotificationPermission !== 'function') return;
  try {
    bridge.requestNotificationPermission();
  } catch {
    // No-op
  }
}

export function isNativeNotificationPermissionGranted(): boolean {
  const bridge = getBridge();
  if (!bridge || typeof bridge.isNotificationPermissionGranted !== 'function') return true;
  try {
    return Boolean(bridge.isNotificationPermissionGranted());
  } catch {
    return true;
  }
}

export function vibrateNative(patternType: 'tap' | 'ready' | 'new_ticket' | 'cancel' | 'urgent' = 'tap'): void {
  const bridge = getBridge();
  if (!bridge || typeof bridge.vibrate !== 'function') return;
  try {
    bridge.vibrate(patternType);
  } catch {
    // No-op
  }
}

export function subscribeNativeAlarmStopped(handler: (alertId?: string) => void): () => void {
  if (typeof window === 'undefined' || typeof handler !== 'function') {
    return () => {};
  }
  const prev = window.smmOnNativeAlarmStopped;
  window.smmOnNativeAlarmStopped = (alertId?: string) => {
    try {
      handler(alertId);
    } finally {
      if (typeof prev === 'function') {
        try {
          prev(alertId);
        } catch {
          // Ignore prior handler errors
        }
      }
    }
  };
  return () => {
    if (window.smmOnNativeAlarmStopped) {
      window.smmOnNativeAlarmStopped = prev;
    }
  };
}
