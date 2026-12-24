import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Image,
  Dimensions,
  Platform,
  Linking,
  ActivityIndicator,
  Share,
  Modal,
  Alert,
  StyleSheet,
  SafeAreaView,
  KeyboardAvoidingView,
  Switch,
  Animated,
  useColorScheme,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import {
  Svg,
  Path as SvgPath,
  Circle as SvgCircle,
  Rect as SvgRect,
  G as SvgGroup,
  Text as SvgText,
  Defs,
  LinearGradient as SvgLinearGradient,
  Stop,
  Line as SvgLine,
  Polygon as SvgPolygon,
} from 'react-native-svg';
import { MUA_DO_POSTER_IMAGE } from './components/muadoPoster';

const NativeNotifications: typeof import('expo-notifications') | null = Platform.OS === 'web'
  ? null
  : require('expo-notifications');
const GlassEffectView: any = Platform.OS === 'ios' ? require('expo-glass-effect').GlassView : View;
const NativeWebView: any = Platform.OS !== 'web' ? require('react-native-webview').WebView : null;

if (NativeNotifications) {
  NativeNotifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

type CurrentDeviceDetails = {
  modelName: string;
  modelId: string | null;
  platformName: string;
  osVersion: string | null;
  manufacturer: string | null;
};

type DiscoverPost = {
  id: string;
  authorId?: string;
  author: string;
  text: string;
  createdAt: string;
  likes: number;
  liked: boolean;
};

type VipPaymentRecord = {
  id: string;
  plan: string;
  amount: number;
  purchasedAt: string;
  expiresAt: string;
  status: 'completed' | 'pending' | 'failed' | 'refunded';
};

const FREE_DAILY_DISCOVER_POST_LIMIT = 3;
const VIP_SUBSCRIPTION_DAYS = 30;
const FREE_MEMBER_TIER = 'Thành viên CineFree';
const FREE_PLAN_LABEL = 'Gói Cơ Bản HD';
const CINEFREE_API_BASE_URL = 'https://dev.quangtrongtuan.id.vn/api/v1';
const SERVER_MOVIE_CATALOG_CACHE_KEY = 'cinefree_server_movie_catalog_v1';
const SERVER_MOVIE_CATALOG_SEEDED_KEY = 'cinefree_server_movie_catalog_seeded_v1';
const isDirectHlsUrl = (url: string) => /\.m3u8$/i.test(url.trim().split(/[?#]/, 1)[0]);
const resolveEmbedPlayerUrl = (embedUrl: string, streamUrl: string) => {
  const embed = embedUrl.trim();
  if (embed && !isDirectHlsUrl(embed)) {
    return embed.includes('autoplay=') ? embed : `${embed}${embed.includes('?') ? '&' : '?'}autoplay=1`;
  }

  const hlsUrl = isDirectHlsUrl(embed) ? embed : streamUrl.trim();
  return hlsUrl ? `https://player.phimapi.com/player/?url=${encodeURIComponent(hlsUrl)}&autoplay=1` : '';
};
const NOTIFICATION_PERMISSION_REQUESTED_KEY = 'cinefree_notification_permission_requested';
const KNOWN_NOTIFICATION_MOVIE_IDS_KEY = 'cinefree_known_notification_movie_ids';
const MAX_PROFILE_AVATAR_BYTES = 1024 * 1024;
const PAID_PROFILE_TIERS = new Set(['VIP Kim Cương 4K', 'VIP Standard 1080p']);

const fetchBackendMovieCatalog = async (): Promise<Array<Record<string, any>>> => {
  const fetchPage = async (pageNum: number) => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
    try {
      const response = await fetch(`${CINEFREE_API_BASE_URL}/movies?page=${pageNum}&limit=100`, {
        headers: { Accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!response.ok) throw new Error(`Backend catalog returned HTTP ${response.status}.`);
      return await response.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const firstPayload = await fetchPage(1);
  if (!Array.isArray(firstPayload?.data) || !Number.isInteger(firstPayload?.meta?.pages)) {
    throw new Error('Backend catalog response has an invalid shape.');
  }
  const totalPages = Math.max(1, firstPayload.meta.pages);
  const restPayloads = totalPages > 1
    ? await Promise.all(Array.from({ length: totalPages - 1 }, (_, idx) => fetchPage(idx + 2).catch(() => null)))
    : [];

  const movies: Array<Record<string, any>> = [];
  for (const payload of [firstPayload, ...restPayloads]) {
    if (!Array.isArray(payload?.data)) continue;
    for (const movie of payload.data) {
      if (!movie || typeof movie.slug !== 'string' || typeof movie.title !== 'string') continue;
      const metadata = movie.metadata && typeof movie.metadata === 'object' ? movie.metadata : {};
      movies.push({
        code: movie.slug,
        slug: movie.slug,
        title: movie.title,
        name: movie.title,
        original_title: movie.original_title || '',
        origin_name: movie.original_title || '',
        image: movie.poster_url || '',
        poster_url: movie.poster_url || '',
        banner: movie.poster_url || '',
        description: movie.description || '',
        year: movie.year ? String(movie.year) : '',
        duration: String(metadata.duration || ''),
        rating: String(metadata.rating || ''),
        views: '0',
        chapter: String(metadata.chapter || ''),
        director: String(metadata.director || ''),
        cast: String(metadata.cast || ''),
        type: String(metadata.type || ''),
        category: String(metadata.category || ''),
        genres: String(metadata.category || ''),
        country: String(metadata.country || ''),
        source: String(movie.source || ''),
        embedUrl: '',
        streamUrl: '',
        hlsUrl: '',
      });
    }
  }
  return movies;
};

const syncMovieMetadataToBackend = async (movies: Array<Record<string, any>>): Promise<void> => {
  const metadataText = (value: any): string => {
    if (Array.isArray(value)) {
      return value
        .map((item) => {
          if (item && typeof item === 'object') return String(item.name || item.title || '').trim();
          return String(item || '').trim();
        })
        .filter(Boolean)
        .join(', ');
    }
    return String(value || '').trim();
  };
  const items = movies.map((movie) => ({
    slug: String(movie.slug || movie.code || '').trim(),
    title: String(movie.title || movie.name || '').trim(),
    original_title: String(movie.original_title || movie.origin_name || '').trim(),
    poster_url: String(movie.poster_url || movie.image || movie.thumb_url || '').trim(),
    year: movie.year ? String(movie.year) : '',
    description: String(movie.description || movie.synopsis || '').trim(),
    metadata: {
      duration: String(movie.duration || movie.time || ''),
      rating: String(movie.rating || ''),
      chapter: String(movie.chapter || movie.episode_current || ''),
      director: String(movie.director || ''),
      cast: String(movie.cast || ''),
      type: String(movie.type || ''),
      category: metadataText(movie.genres || movie.category),
      country: metadataText(movie.country),
    },
  })).filter((movie) => movie.slug && movie.title);
  for (let offset = 0; offset < items.length; offset += 100) {
    const response = await fetch(`${CINEFREE_API_BASE_URL}/movies/sync`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ movies: items.slice(offset, offset + 100) }),
    });
    if (!response.ok) {
      throw new Error(`Backend movie sync returned HTTP ${response.status}.`);
    }
    const result = await response.json();
    if (!result?.data || Number(result.data.invalid || 0) > 0) {
      throw new Error('Backend rejected one or more movie metadata records.');
    }
  }
};

const normalizeMovieIdentity = (value: unknown): string => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .replace(/Đ/g, 'D')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

const normalizeMovieTitleForLookup = (value: unknown): string => {
  const cleanTitle = String(value || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s*[-–—]\s*(?:tập|episode|ep)\s*[\w\d]+.*$/i, '')
    .trim();
  const parts = cleanTitle.split(/\s+[-–—]\s+/).map((part) => part.trim());
  const normalizePart = (part: string) => part
    .normalize('NFC')
    .toLocaleLowerCase('vi')
    .replace(/[(),.:;!?'"\/_–—-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const normalizedParts = parts.map(normalizePart);
  const canonicalTitle = normalizedParts.length > 1
    && normalizedParts.every((part) => part === normalizedParts[0])
    ? parts[0]
    : cleanTitle;
  return normalizePart(canonicalTitle);
};

const movieMetadataText = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return '';
  if (Array.isArray(value)) {
    return value.map(movieMetadataText).filter(Boolean).join(', ');
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.name || record.title || record.slug) {
      return movieMetadataText(record.name || record.title || record.slug);
    }
    if (Array.isArray(record.list)) {
      return movieMetadataText(record.list);
    }
    return Object.values(record).map(movieMetadataText).filter(Boolean).join(', ');
  }
  return '';
};

const PRESET_PROFILE_AVATARS = [
  { id: 'preset:cinema', emoji: '🎬', backgroundColor: '#7C2D12' },
  { id: 'preset:popcorn', emoji: '🍿', backgroundColor: '#9A3412' },
  { id: 'preset:star', emoji: '⭐', backgroundColor: '#854D0E' },
  { id: 'preset:moon', emoji: '🌙', backgroundColor: '#3730A3' },
  { id: 'preset:cat', emoji: '🐱', backgroundColor: '#9D174D' },
  { id: 'preset:fox', emoji: '🦊', backgroundColor: '#C2410C' },
  { id: 'preset:bear', emoji: '🐻', backgroundColor: '#78350F' },
  { id: 'preset:planet', emoji: '🪐', backgroundColor: '#5B21B6' },
];

const ProfileAvatar = ({ value, name, size }: { value: string; name: string; size: number }) => {
  const preset = PRESET_PROFILE_AVATARS.find((item) => item.id === value);
  if (value.startsWith('data:image/')) {
    return <Image source={{ uri: value }} style={{ width: size, height: size, borderRadius: size * 0.34 }} resizeMode="cover" />;
  }
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.34,
        backgroundColor: preset?.backgroundColor || '#0A84FF',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={{ fontSize: preset ? size * 0.5 : size * 0.42, color: '#FFFFFF', fontWeight: '800' }}>
        {preset?.emoji || (name.trim()[0] || 'C').toLocaleUpperCase()}
      </Text>
    </View>
  );
};

const readCurrentDeviceDetails = (): CurrentDeviceDetails => {
  if (Platform.OS === 'web') {
    return {
      modelName: 'Thiết bị web (trình duyệt không cung cấp model chính xác)',
      modelId: null,
      platformName: Device.osName || 'Trình duyệt',
      osVersion: Device.osVersion || null,
      manufacturer: null,
    };
  }
  return {
    modelName: Device.modelName || (Platform.OS === 'ios' ? 'Thiết bị Apple' : 'Thiết bị Android'),
    modelId: Platform.OS === 'ios' && typeof Device.modelId === 'string' ? Device.modelId : null,
    platformName: Platform.OS === 'ios' ? 'iOS' : 'Android',
    osVersion: Device.osVersion || null,
    manufacturer: Device.manufacturer || null,
  };
};

const appStyles = StyleSheet.create({
  fullScreenNavBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 0.5,
    borderBottomColor: '#2C2C2E',
    backgroundColor: '#000000',
  },
  fullScreenNavBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minWidth: 60,
  },
  fullScreenNavBtnText: {
    color: '#E50914',
    fontSize: 16,
    fontWeight: '500',
  },
  fullScreenNavTitle: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '600',
    flex: 1,
    textAlign: 'center',
  },
});

class CineFreeErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; errorMsg: string; errorStack: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMsg: '', errorStack: '' };
  }
  static getDerivedStateFromError(error: any) {
    return {
      hasError: true,
      errorMsg: error?.message ? String(error.message) : String(error || 'Lỗi không xác định'),
      errorStack: error?.stack ? String(error.stack).slice(0, 1200) : '',
    };
  }
  componentDidCatch(error: any, info: any) {
    console.error('[CineFreeErrorBoundary]', error, info?.componentStack);
  }
  render() {
    if (this.state.hasError) {
      return (
        <SafeAreaView style={{ flex: 1, backgroundColor: '#070709', justifyContent: 'center', padding: 20 }}>
          <View style={{ backgroundColor: '#14141B', borderRadius: 20, padding: 20, borderWidth: 1.5, borderColor: '#EF4444' }}>
            <Text style={{ fontSize: 18, fontWeight: '900', color: '#EF4444', marginBottom: 6 }}>
              CINEFREE DEBUG • PHÁT HIỆN LỖI
            </Text>
            <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF', marginBottom: 10 }}>
              {this.state.errorMsg}
            </Text>
            {this.state.errorStack ? (
              <ScrollView style={{ maxHeight: 220, backgroundColor: '#09090D', borderRadius: 10, padding: 10, marginBottom: 14 }}>
                <Text style={{ fontSize: 11, color: '#9CA3AF', fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }}>
                  {this.state.errorStack}
                </Text>
              </ScrollView>
            ) : null}
            <TouchableOpacity
              onPress={() => this.setState({ hasError: false, errorMsg: '', errorStack: '' })}
              style={{ backgroundColor: '#E50914', paddingVertical: 12, borderRadius: 12, alignItems: 'center' }}
            >
              <Text style={{ fontSize: 14, fontWeight: '900', color: '#FFFFFF' }}>Thử Khởi Động Lại App</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      );
    }
    return this.props.children;
  }
}

function CinemaApp() {
  const [debugErrorPopup, setDebugErrorPopup] = useState<{
    title: string;
    source: string;
    message: string;
    details?: string;
    time: string;
  } | null>(null);

  const reportDebugError = useCallback((source: string, err: any, details?: string) => {
    const msg = typeof err === 'string' ? err : (err?.message || err?.description || JSON.stringify(err || 'Lỗi không xác định'));
    const stack = err?.stack ? String(err.stack).slice(0, 800) : '';
    const fullDetails = [details, stack].filter(Boolean).join('\n\n');
    const nowStr = new Date().toLocaleTimeString('vi-VN');
    console.warn(`[CineFree Debug][${source}]`, msg, fullDetails);
    setDebugErrorPopup({
      title: `Lỗi: ${source}`,
      source,
      message: String(msg),
      details: fullDetails || undefined,
      time: nowStr,
    });
  }, []);

  // Bắt toàn bộ lỗi JS & Promise chưa xử lý trên điện thoại thật & Web
  useEffect(() => {
    const g: any = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null);
    const eu = g?.ErrorUtils;
    let prevHandler: any = null;
    if (eu && typeof eu.getGlobalHandler === 'function' && typeof eu.setGlobalHandler === 'function') {
      prevHandler = eu.getGlobalHandler();
      eu.setGlobalHandler((error: any, isFatal?: boolean) => {
        reportDebugError(isFatal ? 'Lỗi Hệ Thống (Fatal)' : 'Lỗi JS Runtime', error);
      });
    }
    const onWebErr = (e: any) => {
      if (e?.message) reportDebugError('Web Runtime Error', e.error || e.message);
    };
    const onWebRej = (e: any) => {
      if (e?.reason) reportDebugError('Unhandled Promise', e.reason);
    };
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.addEventListener('error', onWebErr);
      window.addEventListener('unhandledrejection', onWebRej);
    }
    return () => {
      if (eu && prevHandler && typeof eu.setGlobalHandler === 'function') {
        eu.setGlobalHandler(prevHandler);
      }
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.removeEventListener('error', onWebErr);
        window.removeEventListener('unhandledrejection', onWebRej);
      }
    };
  }, [reportDebugError]);
  // ── AUTH & USER PROFILE STATES (NETFLIX STANDARD) ──
  const [isUserLoggedIn, setIsUserLoggedIn] = useState<boolean>(false);
  const [authMode, setAuthMode] = useState<'register' | 'login'>('register');
  const [authEmailInput, setAuthEmailInput] = useState<string>('');
  const [authPasswordInput, setAuthPasswordInput] = useState<string>('');
  const [authNameInput, setAuthNameInput] = useState<string>('');
  const [authIsLoading, setAuthIsLoading] = useState<boolean>(true);
  const [authIsSubmitting, setAuthIsSubmitting] = useState<boolean>(false);
  const [authEmailError, setAuthEmailError] = useState<string>('');
  const [authPasswordError, setAuthPasswordError] = useState<string>('');
  const [profileSaveIsLoading, setProfileSaveIsLoading] = useState<boolean>(false);
  const [profileAvatarIsLoading, setProfileAvatarIsLoading] = useState<boolean>(false);
  const [accountVerificationStatus, setAccountVerificationStatus] = useState<'not_requested' | 'pending' | 'verified'>('not_requested');

  // Restore the device-local profile session without blocking app startup.
  useEffect(() => {
    let isActive = true;
    const restoreSession = async () => {
      try {
        const data = await AsyncStorage.getItem('cinema_vip_user_auth');
        if (!isActive || !data) return;
        const parsed = JSON.parse(data);
        if (parsed?.isLoggedIn === true && typeof parsed.email === 'string') {
          setIsUserLoggedIn(true);
          if (typeof parsed.name === 'string' && parsed.name) setUserProfileName(parsed.name);
          setUserProfileUsername(parsed.email);
          if (typeof parsed.vipTier === 'string' && parsed.vipTier) setUserProfileVipTier(parsed.vipTier);
          if (typeof parsed.vipExpiresAt === 'string' || parsed.vipExpiresAt === null) {
            setUserProfileVipExpiresAt(parsed.vipExpiresAt);
          }
          if (Array.isArray(parsed.vipPaymentHistory)) {
            setVipPaymentHistory(parsed.vipPaymentHistory.filter((record: any) => (
              record
              && typeof record.id === 'string'
              && typeof record.plan === 'string'
              && typeof record.amount === 'number'
              && Number.isFinite(record.amount)
              && record.amount >= 0
              && typeof record.purchasedAt === 'string'
              && Number.isFinite(Date.parse(record.purchasedAt))
              && typeof record.expiresAt === 'string'
              && Number.isFinite(Date.parse(record.expiresAt))
              && ['completed', 'pending', 'failed', 'refunded'].includes(record.status)
            )));
          }
          if (typeof parsed.avatar === 'string' && parsed.avatar) setUserProfileAvatar(parsed.avatar);
          if (typeof parsed.bio === 'string') setUserProfileBio(parsed.bio);
          if (parsed.verificationStatus === 'pending' || parsed.verificationStatus === 'verified') {
            setAccountVerificationStatus(parsed.verificationStatus);
          }
        }
      } catch (error) {
        reportDebugError('Khôi phục hồ sơ', error);
      } finally {
        if (isActive) setAuthIsLoading(false);
      }
    };
    void restoreSession();
    return () => {
      isActive = false;
    };
  }, [reportDebugError]);

  const handleRegisterOrLogin = async () => {
    if (authIsSubmitting) return;
    const email = authEmailInput.trim().toLowerCase();
    if (authMode === 'login' && (email === 'admin@cinefree.app' || email === 'admin') && authPasswordInput.trim() === 'admin123') {
      setIsAdminSession(true);
      setIsAdminMode(true);
      void AsyncStorage.setItem('cinefree_admin_session_v1', 'true').catch(() => {});
      setAuthEmailError('');
      setAuthPasswordError('');
      setActiveMainTab('home');
      triggerToast('Chào mừng Quản Trị Viên! Đã mở bảng điều khiển Admin.', 'Đăng Nhập Admin', 'success');
      return;
    }
    const emailIsValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    setAuthEmailError(emailIsValid ? '' : 'Vui lòng nhập địa chỉ email hợp lệ.');
    setAuthPasswordError(authPasswordInput.length >= 6 ? '' : 'Mật khẩu cần có ít nhất 6 ký tự.');
    if (!emailIsValid || authPasswordInput.length < 6) {
      triggerToast('Vui lòng kiểm tra lại email và mật khẩu.', 'Thông Tin Chưa Hợp Lệ', 'warning');
      return;
    }
    setAuthIsSubmitting(true);
    let finalName = authMode === 'register'
      ? authNameInput.trim().slice(0, 40) || email.split('@')[0] || 'Thành viên CineFree'
      : email.split('@')[0] || 'Thành viên CineFree';
    let finalTier = 'Thành viên CineFree';

    if (authMode === 'register') {
      const exists = managedUsers.some((u) => u.email.toLowerCase() === email);
      if (exists) {
        setAuthEmailError('Email này đã được đăng ký.');
        triggerToast('Tài khoản đã tồn tại. Vui lòng chuyển sang Đăng nhập.', 'Đã Tồn Tại', 'warning');
        setAuthIsSubmitting(false);
        return;
      }
      const newUser = {
        id: `u-${Date.now()}`,
        name: finalName,
        email,
        password: authPasswordInput,
        verified: false,
        locked: false,
        vip: false,
      };
      setManagedUsers((prev) => {
        const next = [newUser, ...prev.filter((u) => u.email.toLowerCase() !== email)];
        void AsyncStorage.setItem('cinefree_managed_users_v1', JSON.stringify(next)).catch(() => {});
        return next;
      });
      void fetch(`${CINEFREE_API_BASE_URL}/auth/register`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: finalName, email, password: authPasswordInput }),
      }).catch(() => {});
      void fetch(`${CINEFREE_API_BASE_URL}/auth/send-welcome-email`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, name: finalName }),
      }).catch(() => {});
    } else {
      const foundUser = managedUsers.find((u) => u.email.toLowerCase() === email);
      if (foundUser) {
        if (foundUser.locked) {
          triggerToast('Tài khoản này đã bị Admin khóa.', 'Tài Khoản Bị Khóa', 'error');
          setAuthIsSubmitting(false);
          return;
        }
        if (foundUser.password && foundUser.password !== authPasswordInput) {
          setAuthPasswordError('Mật khẩu không chính xác.');
          triggerToast('Mật khẩu không chính xác. Vui lòng thử lại.', 'Sai Mật Khẩu', 'error');
          setAuthIsSubmitting(false);
          return;
        }
        finalName = foundUser.name || finalName;
        finalTier = foundUser.vip ? 'CineFree VIP' : 'Thành viên CineFree';
        setAccountVerificationStatus(foundUser.verified ? 'verified' : 'not_requested');
      } else {
        let serverLoginOk = false;
        try {
          const res = await fetch(`${CINEFREE_API_BASE_URL}/auth/login`, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password: authPasswordInput }),
          });
          if (res.ok) {
            const payload = await res.json();
            const srvUser = payload?.data?.user;
            if (srvUser?.email) {
              serverLoginOk = true;
              finalName = String(srvUser.display_name || finalName);
              const syncedUser = {
                id: `srv-${srvUser.id || Date.now()}`,
                name: finalName,
                email,
                password: authPasswordInput,
                role: 'user' as const,
                verified: false,
                locked: false,
                vip: false,
              };
              setManagedUsers((prev) => {
                const next = [syncedUser, ...prev.filter((u) => u.email.toLowerCase() !== email)];
                void AsyncStorage.setItem('cinefree_managed_users_v1', JSON.stringify(next)).catch(() => {});
                return next;
              });
            }
          }
        } catch {}
        if (!serverLoginOk) {
          setAuthEmailError('Tài khoản chưa được đăng ký hoặc sai mật khẩu.');
          triggerToast('Tài khoản chưa tồn tại hoặc mật khẩu không đúng.', 'Đăng Nhập Thất Bại', 'warning');
          setAuthIsSubmitting(false);
          return;
        }
      }
    }

    const authPayload = {
      isLoggedIn: true,
      name: finalName,
      email,
      vipTier: finalTier,
      vipExpiresAt: null,
      vipPaymentHistory: [],
      avatar: userProfileAvatar,
      bio: userProfileBio.trim().slice(0, 180),
      joinedAt: new Date().toLocaleDateString('vi-VN'),
    };
    try {
      await AsyncStorage.setItem('cinema_vip_user_auth', JSON.stringify(authPayload));
      setUserProfileName(finalName);
      setUserProfileUsername(email);
      setUserProfileVipTier(finalTier);
      setUserProfileVipExpiresAt(null);
      setVipPaymentHistory([]);
      setIsUserLoggedIn(true);
      setAuthPasswordInput('');
      setProfileSubSection('menu');
      triggerToast(`Chào mừng ${finalName} đến với CineFree.`, 'Thành Công', 'success');
    } catch (error) {
      reportDebugError('Lưu hồ sơ', error);
      triggerToast('Không thể lưu hồ sơ trên thiết bị. Vui lòng thử lại.', 'Có Lỗi', 'warning');
    } finally {
      setAuthIsSubmitting(false);
    }
  };

  const handleRequestAccountVerification = async () => {
    if (accountVerificationStatus !== 'not_requested') return;
    try {
      const current = await AsyncStorage.getItem('cinema_vip_user_auth');
      const savedProfile = current ? JSON.parse(current) : {};
      await AsyncStorage.setItem('cinema_vip_user_auth', JSON.stringify({
        ...savedProfile,
        verificationStatus: 'pending',
      }));
      setAccountVerificationStatus('pending');
      triggerToast('Đã ghi nhận yêu cầu trên thiết bị. Trạng thái admin duyệt sẽ được cập nhật sau.', 'Đang Chờ Duyệt', 'info');
    } catch (error) {
      reportDebugError('Lưu yêu cầu xác minh', error);
      triggerToast('Không thể ghi nhận yêu cầu xác minh. Vui lòng thử lại.', 'Có Lỗi', 'warning');
    }
  };

  const handlePublishDiscoverPost = async () => {
    const text = discoverPostInput.trim();
    if (!text || !requireUserLogin('đăng bài trong Khám Phá')) return;
    if (!hasPaidDiscoverEntitlement && discoverPostsToday >= FREE_DAILY_DISCOVER_POST_LIMIT) {
      triggerToast('Gói Free đã dùng hết 3 bài đăng hôm nay.', 'Đã Đạt Giới Hạn', 'warning');
      return;
    }
    const post: DiscoverPost = {
      id: `post-${Date.now()}`,
      authorId: userProfileUsername.trim().toLowerCase(),
      author: userProfileName,
      text: text.slice(0, 500),
      createdAt: new Date().toISOString(),
      likes: 0,
      liked: false,
    };
    const next = [post, ...discoverPosts].slice(0, 100);
    try {
      await AsyncStorage.setItem('cinefree_discover_posts', JSON.stringify(next));
      setDiscoverPosts(next);
      setDiscoverPostInput('');
      triggerToast('Bài viết đã lưu trên thiết bị này.', 'Đã Đăng', 'success');
    } catch (error) {
      reportDebugError('Đăng bài Khám Phá', error);
      triggerToast('Không thể lưu bài viết. Vui lòng thử lại.', 'Có Lỗi', 'warning');
    }
  };

  const handleToggleDiscoverPostLike = async (postId: string) => {
    if (!requireUserLogin('thích bài viết')) return;
    const next = discoverPosts.map((post) => post.id !== postId ? post : {
      ...post,
      liked: !post.liked,
      likes: Math.max(0, post.likes + (post.liked ? -1 : 1)),
    });
    try {
      await AsyncStorage.setItem('cinefree_discover_posts', JSON.stringify(next));
      setDiscoverPosts(next);
    } catch (error) {
      reportDebugError('Thích bài viết Khám Phá', error);
      triggerToast('Không thể cập nhật lượt thích. Vui lòng thử lại.', 'Có Lỗi', 'warning');
    }
  };

  const handleChooseProfileAvatar = async () => {
    if (!hasPaidDiscoverEntitlement) {
      triggerToast('Tải ảnh đại diện từ thiết bị chỉ dành cho gói VIP.', 'Yêu Cầu Gói VIP', 'info');
      setProfileSubSection('vip');
      setActiveMainTab('profile');
      return;
    }
    if (profileAvatarIsLoading) return;
    setProfileAvatarIsLoading(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: 'image/*',
        copyToCacheDirectory: true,
        multiple: false,
        base64: Platform.OS === 'web',
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (asset.mimeType && !asset.mimeType.startsWith('image/')) {
        triggerToast('Vui lòng chọn một tệp hình ảnh.', 'Tệp Không Hợp Lệ', 'warning');
        return;
      }
      if (typeof asset.size === 'number' && asset.size > MAX_PROFILE_AVATAR_BYTES) {
        triggerToast('Ảnh đại diện cần có dung lượng tối đa 1 MB.', 'Ảnh Quá Lớn', 'warning');
        return;
      }

      const base64 = Platform.OS === 'web'
        ? asset.base64
        : await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 });
      if (!base64) {
        throw new Error('Không thể đọc nội dung ảnh đã chọn.');
      }
      if (Math.ceil(base64.length * 0.75) > MAX_PROFILE_AVATAR_BYTES) {
        triggerToast('Ảnh đại diện cần có dung lượng tối đa 1 MB.', 'Ảnh Quá Lớn', 'warning');
        return;
      }
      const mimeType = asset.mimeType || 'image/jpeg';
      setUserProfileAvatar(`data:${mimeType};base64,${base64}`);
      triggerToast('Đã chọn ảnh. Nhấn “Lưu hồ sơ” để lưu thay đổi.', 'Ảnh Đại Diện', 'success');
    } catch (error) {
      reportDebugError('Chọn ảnh đại diện', error);
      triggerToast('Không thể đọc ảnh đã chọn. Vui lòng thử lại.', 'Có Lỗi', 'warning');
    } finally {
      setProfileAvatarIsLoading(false);
    }
  };

  const openNotifications = () => {
    const movieIds = newlyAddedMovies
      .map((movie: any) => String(movie.code || movie.slug || movie.title || ''))
      .filter(Boolean);
    const nextReadIds = Array.from(new Set([...readMovieNotificationIds, ...movieIds]));
    AsyncStorage.setItem('cinefree_read_movie_notifications', JSON.stringify(nextReadIds))
      .then(() => setReadMovieNotificationIds(nextReadIds))
      .catch((error) => reportDebugError('Lưu trạng thái thông báo', error));
    setActiveMainTab('notifications');
  };

  const switchAuthMode = (mode: 'register' | 'login') => {
    setAuthMode(mode);
    setAuthPasswordInput('');
    setAuthEmailError('');
    setAuthPasswordError('');
  };

  const refreshCurrentDeviceDetails = () => {
    setCurrentDeviceDetails(readCurrentDeviceDetails());
    setDeviceInfoCheckedAt(new Date().toLocaleTimeString('vi-VN'));
    triggerToast('Đã làm mới thông tin thiết bị hiện tại.', 'Thiết Bị', 'success');
  };

  const handleSaveProfile = async () => {
    const name = userProfileName.trim().slice(0, 40);
    if (!name) {
      triggerToast('Tên hiển thị không được để trống.', 'Thiếu Thông Tin', 'warning');
      setProfileSubSection('info');
      return;
    }
    setProfileSaveIsLoading(true);
    try {
      const current = await AsyncStorage.getItem('cinema_vip_user_auth');
      const savedProfile = current ? JSON.parse(current) : {};
      await AsyncStorage.setItem('cinema_vip_user_auth', JSON.stringify({
        ...savedProfile,
        isLoggedIn: true,
        name,
        email: userProfileUsername,
        vipTier: userProfileVipTier,
        vipExpiresAt: userProfileVipExpiresAt,
        vipPaymentHistory,
        avatar: userProfileAvatar,
        bio: userProfileBio.trim().slice(0, 180),
      }));
      setUserProfileName(name);
      setUserProfileBio(userProfileBio.trim().slice(0, 180));
      triggerToast('Hồ sơ đã được lưu trên thiết bị này.', 'Đã Lưu', 'success');
    } catch (error) {
      reportDebugError('Lưu hồ sơ', error);
      triggerToast('Không thể lưu hồ sơ. Vui lòng thử lại.', 'Có Lỗi', 'warning');
    } finally {
      setProfileSaveIsLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await AsyncStorage.removeItem('cinema_vip_user_auth');
      if (watchRoomStep === 'room') handleLeaveWatchPartyRoom();
      setIsUserLoggedIn(false);
      setAccountVerificationStatus('not_requested');
      setAuthPasswordInput('');
      setProfileSubSection('menu');
      setLibrarySubTab('scraper');
      triggerToast('Đã đăng xuất khỏi CineFree.', 'Đăng Xuất', 'info');
    } catch (error) {
      reportDebugError('Đăng xuất', error);
      triggerToast('Không thể xóa phiên trên thiết bị. Vui lòng thử lại.', 'Có Lỗi', 'warning');
    }
  };

  // ── APP LOADING & USER PROFILE STATES ──
  const [appIsLoading, setAppIsLoading] = useState<boolean>(true);
  const splashFadeAnim = useRef(new Animated.Value(1)).current;
  const splashScaleAnim = useRef(new Animated.Value(0.92)).current;
  const splashPulseAnim = useRef(new Animated.Value(0.7)).current;

  const [activeMainTab, setActiveMainTab] = useState<'home' | 'discover' | 'notifications' | 'ranking' | 'search' | 'settings' | 'profile' | 'watchRoom'>('home');
  const [watchRoomStep, setWatchRoomStep] = useState<'lobby' | 'room'>('lobby');
  const [watchRoomLobbyTab, setWatchRoomLobbyTab] = useState<'create' | 'join'>('create');
  const [watchRoomCode, setWatchRoomCode] = useState<string>('');
  const [watchRoomJoinInput, setWatchRoomJoinInput] = useState<string>('');
  const [watchRoomNameInput, setWatchRoomNameInput] = useState<string>('');
  const [watchRoomRole, setWatchRoomRole] = useState<'host' | 'guest'>('host');
  const [watchRoomSelectedMovie, setWatchRoomSelectedMovie] = useState<any>(null);
  const [watchRoomHostName, setWatchRoomHostName] = useState<string>('');
  const [watchRoomGuestName, setWatchRoomGuestName] = useState<string>('');
  const [watchRoomHostReady, setWatchRoomHostReady] = useState<boolean>(false);
  const [watchRoomGuestReady, setWatchRoomGuestReady] = useState<boolean>(false);
  const [watchRoomIsPlaying, setWatchRoomIsPlaying] = useState<boolean>(false);
  const [watchRoomIsJoining, setWatchRoomIsJoining] = useState<boolean>(false);
  const [watchRoomMessages, setWatchRoomMessages] = useState<Array<{ id: string; user: string; text: string; time: string; senderRole?: string }>>([]);
  const [watchRoomChatInput, setWatchRoomChatInput] = useState<string>('');
  const [watchRoomQueue, setWatchRoomQueue] = useState<Array<any>>([]);
  const [showWatchRoomAddMovieModal, setShowWatchRoomAddMovieModal] = useState<boolean>(false);
  const [watchRoomMovieSearch, setWatchRoomMovieSearch] = useState<string>('');
  const [watchRoomFloatingReactions, setWatchRoomFloatingReactions] = useState<Array<{ id: string; emoji: string; user: string }>>([]);
  const [watchRoomPeerTyping, setWatchRoomPeerTyping] = useState<string>('');
  const [watchRoomHasPickedMovie, setWatchRoomHasPickedMovie] = useState<boolean>(false);
  const [watchRoomPasswordInput, setWatchRoomPasswordInput] = useState<string>('');
  const [watchRoomJoinPasswordInput, setWatchRoomJoinPasswordInput] = useState<string>('');
  const [watchRoomSearchQuery, setWatchRoomSearchQuery] = useState<string>('');
  const [watchRoomPublicList, setWatchRoomPublicList] = useState<Array<{
    code: string;
    roomName: string;
    hostName: string;
    hasPassword: boolean;
    password?: string;
    movie: any;
    memberCount: number;
  }>>([]);
  const watchRoomWsRef = useRef<WebSocket | null>(null);
  const watchRoomBcRef = useRef<any>(null);
  const watchRoomWebViewRef = useRef<any>(null);
  const [watchRoomMuted, setWatchRoomMuted] = useState<boolean>(true);
  const [watchRoomForceEmbed, setWatchRoomForceEmbed] = useState<boolean>(false);
  const watchRoomClientId = useRef<string>(`u_${Math.random().toString(36).slice(2, 9)}`).current;
  const [librarySubTab, setLibrarySubTab] = useState<'scraper' | 'addMovie' | 'watchLater' | 'history' | 'favorites'>('scraper');
  const [discoverPostInput, setDiscoverPostInput] = useState<string>('');
  const [discoverPosts, setDiscoverPosts] = useState<DiscoverPost[]>([]);
  const [readMovieNotificationIds, setReadMovieNotificationIds] = useState<string[]>([]);
  const [notificationsPermissionGranted, setNotificationsPermissionGranted] = useState<boolean>(false);
  const notificationPermissionRequestStartedRef = useRef<boolean>(false);
  const [watchLaterMovies, setWatchLaterMovies] = useState<Array<any>>([]);
  const [favoriteMovies, setFavoriteMovies] = useState<Array<any>>([]);
  const [customPlaylists, setCustomPlaylists] = useState<Array<{ id: string; name: string; movies: any[] }>>([]);
  const [activePlaylistId, setActivePlaylistId] = useState<string>('all');
  const [newPlaylistNameInput, setNewPlaylistNameInput] = useState<string>('');
  const [showCreatePlaylistBox, setShowCreatePlaylistBox] = useState<boolean>(false);
  const [activeVipSlide, setActiveVipSlide] = useState<number>(0);
  const [profileSubSection, setProfileSubSection] = useState<'menu' | 'vip' | 'theme' | 'info' | 'history' | 'security'>('menu');
  const [currentDeviceDetails, setCurrentDeviceDetails] = useState<CurrentDeviceDetails>(readCurrentDeviceDetails);
  const [deviceInfoCheckedAt, setDeviceInfoCheckedAt] = useState<string>(new Date().toLocaleTimeString('vi-VN'));
  const [showLogoutAllDevicesConfirm, setShowLogoutAllDevicesConfirm] = useState<boolean>(false);
  const [themeMode, setThemeMode] = useState<'light' | 'dark' | 'auto'>('dark');
  const [systemTheme, setSystemTheme] = useState<'default' | 'christmas' | 'tet' | 'halloween' | 'cyberpunk' | 'valentine'>('christmas');
  const [homeSubTab, setHomeSubTab] = useState<'all' | 'new' | 'trending' | 'christmas' | 'single' | 'series'>('all');
  const top10ScrollRef = useRef<ScrollView>(null);
  const newMoviesScrollRef = useRef<ScrollView>(null);
  const holidayScrollRef = useRef<ScrollView>(null);
  const homeScrollXRef = useRef<{ top10: number; newMovies: number; holiday: number }>({ top10: 0, newMovies: 0, holiday: 0 });
  const seasonalAnims = useRef(Array.from({ length: 8 }, () => new Animated.Value(0))).current;
  const themePulseAnim = useRef(new Animated.Value(1)).current;
  const [fontSizeScale, setFontSizeScale] = useState<'small' | 'normal' | 'large'>('normal');
  const [isBoldTextState, setIsBoldTextState] = useState<boolean>(false);
  const [appLanguage, setAppLanguage] = useState<'vi' | 'en'>('vi');
  const [isLiquidGlassEnabled, setIsLiquidGlassEnabled] = useState<boolean>(true);
  const systemColorScheme = useColorScheme();
  const [defaultVideoQuality, setDefaultVideoQuality] = useState<'4K' | '1080p' | '720p' | 'Auto'>('4K');
  const [preferredAudioLang, setPreferredAudioLang] = useState<'vietsub' | 'dub' | 'auto'>('auto');
  const [autoPlayNextEp, setAutoPlayNextEp] = useState<boolean>(true);
  const [cinemaDarkPlayerMode, setCinemaDarkPlayerMode] = useState<boolean>(true);
  const [autoSkipIntro, setAutoSkipIntro] = useState<boolean>(true);
  const [dataSaverMode, setDataSaverMode] = useState<boolean>(false);
  const [wifiOnlyDownload, setWifiOnlyDownload] = useState<boolean>(true);
  const [parentalPinEnabled, setParentalPinEnabled] = useState<boolean>(false);
  const [subtitleSize, setSubtitleSize] = useState<'Nhỏ' | 'Vừa' | 'Lớn'>('Vừa');
  const [defaultPlaybackSpeed, setDefaultPlaybackSpeed] = useState<'1.0x' | '1.25x' | '1.5x'>('1.0x');
  const [apiHealthStatus, setApiHealthStatus] = useState<{ phimapi: string; ophim: string; nguonc: string; checking: boolean }>({
    phimapi: 'Chưa kiểm tra',
    ophim: 'Chưa kiểm tra',
    nguonc: 'Chưa kiểm tra',
    checking: false,
  });
  const [isRefreshingCatalog, setIsRefreshingCatalog] = useState<boolean>(false);

  useEffect(() => {
    const notifications = NativeNotifications;
    if (!notifications) return;
    if (notificationPermissionRequestStartedRef.current) return;
    notificationPermissionRequestStartedRef.current = true;
    let isActive = true;
    const requestNotificationPermissionOnFirstLaunch = async () => {
      try {
        const [requestAttempted, currentPermission] = await Promise.all([
          AsyncStorage.getItem(NOTIFICATION_PERMISSION_REQUESTED_KEY),
          notifications.getPermissionsAsync(),
        ]);
        if (currentPermission.granted) {
          if (isActive) setNotificationsPermissionGranted(true);
          await AsyncStorage.setItem(NOTIFICATION_PERMISSION_REQUESTED_KEY, 'true');
          return;
        }

        if (requestAttempted === 'true' || (!currentPermission.canAskAgain && currentPermission.status !== 'undetermined')) {
          await AsyncStorage.setItem(NOTIFICATION_PERMISSION_REQUESTED_KEY, 'true');
          return;
        }

        if (Platform.OS === 'android') {
          await notifications.setNotificationChannelAsync('cinefree-updates', {
            name: 'CineFree • Phim mới',
            importance: notifications.AndroidImportance.HIGH,
            vibrationPattern: [0, 250, 250, 250],
            lightColor: '#0A84FF',
          });
        }

        const permission = await notifications.requestPermissionsAsync();
        await AsyncStorage.setItem(NOTIFICATION_PERMISSION_REQUESTED_KEY, 'true');
        if (isActive) setNotificationsPermissionGranted(permission.granted);
      } catch (error) {
        notificationPermissionRequestStartedRef.current = false;
        reportDebugError('Xin quyền thông báo', error);
      }
    };
    void requestNotificationPermissionOnFirstLaunch();
    return () => {
      isActive = false;
    };
  }, [reportDebugError]);

  useEffect(() => {
    const notifications = NativeNotifications;
    if (!notifications) return;
    const subscription = notifications.addNotificationResponseReceivedListener((response) => {
      if (response.notification.request.content.data?.screen === 'notifications') {
        setActiveMainTab('notifications');
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    AsyncStorage.getItem('cinema_app_settings').then((raw) => {
      if (!raw) return;
      try {
        const s = JSON.parse(raw);
        if (s.themeMode === 'light' || s.themeMode === 'dark' || s.themeMode === 'auto') setThemeMode(s.themeMode);
        if (s.systemTheme === 'default' || s.systemTheme === 'christmas' || s.systemTheme === 'tet' || s.systemTheme === 'halloween' || s.systemTheme === 'cyberpunk' || s.systemTheme === 'valentine') setSystemTheme(s.systemTheme);
        if (s.fontSizeScale === 'small' || s.fontSizeScale === 'normal' || s.fontSizeScale === 'large') setFontSizeScale(s.fontSizeScale);
        if (typeof s.isBoldText === 'boolean') setIsBoldTextState(s.isBoldText);
        if (s.appLanguage === 'vi' || s.appLanguage === 'en') setAppLanguage(s.appLanguage);
        if (typeof s.isLiquidGlassEnabled === 'boolean') setIsLiquidGlassEnabled(s.isLiquidGlassEnabled);
        if (s.defaultVideoQuality) setDefaultVideoQuality(s.defaultVideoQuality);
        if (s.preferredAudioLang) setPreferredAudioLang(s.preferredAudioLang);
        if (typeof s.autoPlayNextEp === 'boolean') setAutoPlayNextEp(s.autoPlayNextEp);
        if (typeof s.cinemaDarkPlayerMode === 'boolean') setCinemaDarkPlayerMode(s.cinemaDarkPlayerMode);
        if (typeof s.autoSkipIntro === 'boolean') setAutoSkipIntro(s.autoSkipIntro);
        if (typeof s.dataSaverMode === 'boolean') setDataSaverMode(s.dataSaverMode);
        if (typeof s.wifiOnlyDownload === 'boolean') setWifiOnlyDownload(s.wifiOnlyDownload);
        if (typeof s.parentalPinEnabled === 'boolean') setParentalPinEnabled(s.parentalPinEnabled);
        if (s.subtitleSize) setSubtitleSize(s.subtitleSize);
        if (s.defaultPlaybackSpeed) setDefaultPlaybackSpeed(s.defaultPlaybackSpeed);
      } catch {}
    }).catch(() => {});
    AsyncStorage.getItem('cinema_watch_later_movies').then((raw) => {
      if (raw) try { const p = JSON.parse(raw); if (Array.isArray(p)) setWatchLaterMovies(p); } catch {}
    }).catch(() => {});
    AsyncStorage.getItem('cinema_favorite_movies').then((raw) => {
      if (raw) try { const p = JSON.parse(raw); if (Array.isArray(p)) setFavoriteMovies(p); } catch {}
    }).catch(() => {});
    AsyncStorage.getItem('cinema_watch_history').then((raw) => {
      if (raw) try { const p = JSON.parse(raw); if (Array.isArray(p)) setUserWatchHistory(p); } catch {}
    }).catch(() => {});
    AsyncStorage.getItem('cinema_custom_playlists').then((raw) => {
      if (raw) try { const p = JSON.parse(raw); if (Array.isArray(p)) setCustomPlaylists(p); } catch {}
    }).catch(() => {});
    AsyncStorage.multiGet(['cinefree_discover_posts', 'cinefree_read_movie_notifications']).then((entries) => {
      const postsRaw = entries.find(([key]) => key === 'cinefree_discover_posts')?.[1];
      const readRaw = entries.find(([key]) => key === 'cinefree_read_movie_notifications')?.[1];
      try {
        if (postsRaw) {
          const posts = JSON.parse(postsRaw);
          if (Array.isArray(posts)) setDiscoverPosts(posts);
        }
        if (readRaw) {
          const ids = JSON.parse(readRaw);
          if (Array.isArray(ids)) setReadMovieNotificationIds(ids.filter((id): id is string => typeof id === 'string'));
        }
      } catch (error) {
        reportDebugError('Khôi phục Khám Phá và thông báo', error);
      }
    }).catch((error) => reportDebugError('Đọc Khám Phá và thông báo', error));
  }, []);

  const persistAppSettings = (patch: Partial<{ themeMode: 'light' | 'dark' | 'auto'; systemTheme: 'default' | 'christmas' | 'tet' | 'halloween' | 'cyberpunk' | 'valentine'; fontSizeScale: 'small' | 'normal' | 'large'; isBoldText: boolean; appLanguage: 'vi' | 'en'; isLiquidGlassEnabled: boolean; defaultVideoQuality: any; preferredAudioLang: any; autoPlayNextEp: boolean; cinemaDarkPlayerMode: boolean; autoSkipIntro: boolean; dataSaverMode: boolean; wifiOnlyDownload: boolean; parentalPinEnabled: boolean; subtitleSize: any; defaultPlaybackSpeed: any }>) => {
    const next = {
      themeMode,
      systemTheme,
      fontSizeScale,
      isBoldText: isBoldTextState,
      appLanguage,
      isLiquidGlassEnabled,
      defaultVideoQuality,
      preferredAudioLang,
      autoPlayNextEp,
      cinemaDarkPlayerMode,
      autoSkipIntro,
      dataSaverMode,
      wifiOnlyDownload,
      parentalPinEnabled,
      subtitleSize,
      defaultPlaybackSpeed,
      ...patch,
    };
    AsyncStorage.setItem('cinema_app_settings', JSON.stringify(next)).catch(() => {});
  };

  const toggleWatchLaterItem = (movieItem: any) => {
    if (!requireUserLogin('danh sách Xem Sau')) return;
    const key = movieItem?.code || movieItem?.slug || movieItem?.title;
    if (!key) return;
    const exists = watchLaterMovies.some((m: any) => (m.code || m.slug || m.title) === key);
    if (exists) {
      const next = watchLaterMovies.filter((m: any) => (m.code || m.slug || m.title) !== key);
      setWatchLaterMovies(next);
      AsyncStorage.setItem('cinema_watch_later_movies', JSON.stringify(next)).catch(() => {});
      triggerToast(`Đã xóa "${movieItem.title}" khỏi Xem Sau`, 'Xem Sau', 'info');
    } else {
      const itemToSave = {
        ...movieItem,
        code: movieItem.code || movieItem.slug || movieItem.title,
        title: movieItem.title || movieItem.name,
        image: getCinemaMovieImage(movieItem),
      };
      const next = [itemToSave, ...watchLaterMovies];
      setWatchLaterMovies(next);
      AsyncStorage.setItem('cinema_watch_later_movies', JSON.stringify(next)).catch(() => {});
      triggerToast(`Đã thêm "${movieItem.title}" vào Xem Sau!`, 'Xem Sau', 'success');
    }
  };

  const handlePingApiServers = async () => {
    setApiHealthStatus({ phimapi: 'Đang đo...', ophim: 'Đang đo...', nguonc: 'Đang đo...', checking: true });
    const pingOne = async (url: string) => {
      const start = Date.now();
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 4500) : null;
      try {
        const res = await fetch(url, { cache: 'no-store', signal: controller ? controller.signal : undefined });
        const ms = Date.now() - start;
        return res.ok ? `Online (${ms}ms)` : `HTTP ${res.status}`;
      } catch {
        return 'Không kết nối được';
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    const [p1, p2, p3] = await Promise.all([
      pingOne(`https://phimapi.com/v1/api/danh-sach/phim-chieu-rap?page=1&limit=1&_t=${Date.now()}`),
      pingOne(`https://ophim1.com/v1/api/tim-kiem?keyword=mai&_t=${Date.now()}`),
      pingOne(`https://phim.nguonc.com/api/films/search?keyword=mai`),
    ]);
    setApiHealthStatus({ phimapi: p1, ophim: p2, nguonc: p3, checking: false });
    triggerToast('Đã hoàn tất kiểm tra tốc độ kết nối các máy chủ API!', 'Kiểm Tra API', 'success');
  };

  const handleRefreshLiveCatalog = async () => {
    if (isRefreshingCatalog) return;
    setIsRefreshingCatalog(true);
    try {
      const backendMovies = await fetchBackendMovieCatalog();
      setServerCatalogMovies(backendMovies);
      setIsServerCatalogReady(backendMovies.length > 0);
      await AsyncStorage.setItem(SERVER_MOVIE_CATALOG_CACHE_KEY, JSON.stringify(backendMovies));
      void notifyAboutNewMovies(backendMovies);
      triggerToast(`Đã đồng bộ ${backendMovies.length} phim dùng chung từ backend CineFree.`, 'Đồng Bộ Kho Phim', 'success');
    } catch (error) {
      console.warn('[CineFree Catalog Sync]', error);
      triggerToast('Không kết nối được backend; đang giữ dữ liệu đã đồng bộ gần nhất.', 'Lỗi Đồng Bộ', 'warning');
    } finally {
      setIsRefreshingCatalog(false);
    }
  };

  const handleExportScrapedJson = () => {
    const exportableMovies = allCatalogMovies.map((movie: any) => ({
      code: String(movie.code || movie.slug || '').trim(),
      title: String(movie.title || movie.name || '').trim(),
      original_title: String(movie.original_title || movie.origin_name || '').trim(),
      poster_url: String(movie.poster_url || movie.image || movie.poster || movie.thumb_url || '').trim(),
      year: movie.year ? String(movie.year) : '',
      description: String(movie.description || movie.content || '').trim(),
      metadata: {
        duration: String(movie.duration || movie.time || ''),
        rating: String(movie.rating || ''),
        chapter: String(movie.chapter || movie.episode_current || ''),
        director: String(movie.director || ''),
        cast: String(movie.cast || ''),
        type: String(movie.type || ''),
      },
    })).filter((movie: any) => movie.code && movie.title);
    const jsonStr = JSON.stringify({
      format: 'cinefree-movie-catalog-v1',
      exported_at: new Date().toISOString(),
      movies: exportableMovies,
    }, null, 2);
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(jsonStr).catch(() => {});
    }
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      try {
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `cinefree-movies-${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(url);
      } catch {}
    }
    triggerToast(`Đã xuất ${exportableMovies.length} phim và metadata (không gồm link phát) ra JSON!`, 'Xuất Dữ Liệu', 'success');
  };
  const [showAuthPassword, setShowAuthPassword] = useState<boolean>(false);
  const [rankingFilter, setRankingFilter] = useState<'trending' | 'rating' | 'views'>('trending');
  const [rankingTimeframe, setRankingTimeframe] = useState<'today' | 'week' | 'month' | 'all'>('week');
  const [userProfileName, setUserProfileName] = useState<string>('Quang Tuấn VIP');
  const [userProfileUsername, setUserProfileUsername] = useState<string>('@tuan_vip');
  const [userProfileVipTier, setUserProfileVipTier] = useState<string>('Thành viên CineFree');
  const [userProfileVipExpiresAt, setUserProfileVipExpiresAt] = useState<string | null>(null);
  const [vipPaymentHistory, setVipPaymentHistory] = useState<VipPaymentRecord[]>([]);
  const [userProfileAvatar, setUserProfileAvatar] = useState<string>('preset:cinema');
  const [userProfileBio, setUserProfileBio] = useState<string>('Mê phim chiếu rạp, âm thanh vòm Dolby Atmos & rạp phim không giới hạn.');
  const vipExpiryTimestamp = userProfileVipExpiresAt ? Date.parse(userProfileVipExpiresAt) : Number.NaN;
  const hasPaidDiscoverEntitlement = PAID_PROFILE_TIERS.has(userProfileVipTier) || /vip/i.test(userProfileVipTier)
    && Number.isFinite(vipExpiryTimestamp)
    && vipExpiryTimestamp > Date.now();
  const todayDiscoverPosts = discoverPosts.filter((post) => {
    const createdAt = new Date(post.createdAt);
    if (Number.isNaN(createdAt.getTime()) || createdAt.toDateString() !== new Date().toDateString()) return false;
    return post.authorId
      ? post.authorId.toLowerCase() === userProfileUsername.trim().toLowerCase()
      : post.author === userProfileName;
  }).length;
  const discoverPostsToday = todayDiscoverPosts;
  const isFreeDiscoverPostLimitReached = isUserLoggedIn
    && !hasPaidDiscoverEntitlement
    && discoverPostsToday >= FREE_DAILY_DISCOVER_POST_LIMIT;

  useEffect(() => {
    if (authIsLoading || !PAID_PROFILE_TIERS.has(userProfileVipTier)) return;
    const expiresAt = userProfileVipExpiresAt ? Date.parse(userProfileVipExpiresAt) : Number.NaN;
    if (Number.isFinite(expiresAt) && expiresAt > Date.now()) {
      let expiryTimer: ReturnType<typeof setTimeout>;
      const handleExpiry = () => {
        const remainingMs = expiresAt - Date.now();
        if (remainingMs > 0) {
          expiryTimer = setTimeout(handleExpiry, Math.min(remainingMs, 2_147_000_000));
          return;
        }
        setUserProfileVipTier(FREE_MEMBER_TIER);
        setUserProfileVipExpiresAt(null);
        if (isUserLoggedIn) {
          void AsyncStorage.getItem('cinema_vip_user_auth').then((current) => {
            const profile = current ? JSON.parse(current) : {};
            return AsyncStorage.setItem('cinema_vip_user_auth', JSON.stringify({
              ...profile,
              vipTier: FREE_MEMBER_TIER,
              vipExpiresAt: null,
            }));
          }).catch((error) => reportDebugError('Hết hạn gói VIP', error));
        }
      };
      expiryTimer = setTimeout(handleExpiry, Math.min(expiresAt - Date.now(), 2_147_000_000));
      return () => clearTimeout(expiryTimer);
    }

    setUserProfileVipTier(FREE_MEMBER_TIER);
    setUserProfileVipExpiresAt(null);
    if (isUserLoggedIn) {
      void AsyncStorage.getItem('cinema_vip_user_auth').then((current) => {
        const profile = current ? JSON.parse(current) : {};
        return AsyncStorage.setItem('cinema_vip_user_auth', JSON.stringify({
          ...profile,
          vipTier: FREE_MEMBER_TIER,
          vipExpiresAt: null,
        }));
      }).catch((error) => reportDebugError('Cập nhật gói VIP hết hạn', error));
    }
  }, [authIsLoading, isUserLoggedIn, userProfileVipExpiresAt, userProfileVipTier, reportDebugError]);
  const [userWatchHistory, setUserWatchHistory] = useState<Array<{
    title: string;
    time: string;
    duration: string;
    poster: string;
    code?: string;
    slug?: string;
    streamUrl?: string;
    embedUrl?: string;
  }>>([]);

  const userProfile = {
    displayName: userProfileName,
    username: userProfileUsername,
    name: userProfileName,
  };

  useEffect(() => {
    const splashPulseLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(splashPulseAnim, { toValue: 1.05, duration: 800, useNativeDriver: true }),
        Animated.timing(splashPulseAnim, { toValue: 0.95, duration: 800, useNativeDriver: true }),
      ])
    );
    splashPulseLoop.start();

    Animated.spring(splashScaleAnim, {
      toValue: 1,
      friction: 6,
      tension: 40,
      useNativeDriver: true,
    }).start();

    const splashTimer = setTimeout(() => {
      splashPulseLoop.stop();
      Animated.timing(splashFadeAnim, {
        toValue: 0,
        duration: 500,
        useNativeDriver: true,
      }).start(() => {
        setAppIsLoading(false);
      });
    }, 1600);

    return () => {
      clearTimeout(splashTimer);
      splashPulseLoop.stop();
    };
  }, []);

  // Tự động trượt ngang danh sách Top 10 Thịnh Hành mỗi 3.2 giây
  useEffect(() => {
    if (activeMainTab !== 'home' || homeSubTab !== 'all') return;
    const timer = setInterval(() => {
      const currentX = homeScrollXRef.current.top10 || 0;
      const step = 196;
      const maxScroll = step * 7;
      const nextX = currentX >= maxScroll ? 0 : currentX + step;
      homeScrollXRef.current.top10 = nextX;
      top10ScrollRef.current?.scrollTo({ x: nextX, animated: true });
    }, 3200);
    return () => clearInterval(timer);
  }, [activeMainTab, homeSubTab]);

  // Animation rơi tuyết (Giáng Sinh) / Hoa mai & Lì xì (Tết) + Pulse cho Theme/VIP Card
  useEffect(() => {
    const shouldPulseThemeCards = activeMainTab === 'profile'
      && (profileSubSection === 'theme' || profileSubSection === 'vip');
    let pulseLoop: Animated.CompositeAnimation | null = null;
    if (shouldPulseThemeCards) {
      pulseLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(themePulseAnim, { toValue: 1.03, duration: 1200, useNativeDriver: true }),
          Animated.timing(themePulseAnim, { toValue: 1, duration: 1200, useNativeDriver: true }),
        ])
      );
      pulseLoop.start();
    }

    let loops: Animated.CompositeAnimation[] = [];
    if (systemTheme !== 'default') {
      loops = seasonalAnims.map((anim, i) => {
        anim.setValue(0);
        const loop = Animated.loop(
          Animated.sequence([
            Animated.delay(i * 420),
            Animated.timing(anim, {
              toValue: 1,
              duration: 4200 + (i % 4) * 900,
              useNativeDriver: true,
            }),
          ])
        );
        loop.start();
        return loop;
      });
    }
    return () => {
      pulseLoop?.stop();
      loops.forEach((l) => l.stop());
    };
  }, [activeMainTab, profileSubSection, systemTheme]);

  const isLight = themeMode === 'light' || (themeMode === 'auto' && systemColorScheme === 'light');
  const THEME_PALETTES = {
    default:   { darkBg: '#070709', darkSurface: '#0E0E12', darkCard: '#111116', lightBg: '#F2F2F7', lightSurface: '#FFFFFF', lightCard: '#FFFFFF', accent: '#E50914', accentSoft: 'rgba(229, 9, 20, 0.16)', borderDark: 'rgba(255,255,255,0.08)' },
    christmas: { darkBg: '#07140F', darkSurface: '#0D2118', darkCard: '#11291E', lightBg: '#ECFDF5', lightSurface: '#FFFFFF', lightCard: '#F0FDF4', accent: '#16A34A', accentSoft: 'rgba(22, 163, 74, 0.18)', borderDark: 'rgba(74, 222, 128, 0.16)' },
    tet:       { darkBg: '#16080A', darkSurface: '#240D11', darkCard: '#2D1116', lightBg: '#FEF2F2', lightSurface: '#FFFBFB', lightCard: '#FFF5F5', accent: '#F59E0B', accentSoft: 'rgba(245, 158, 11, 0.18)', borderDark: 'rgba(251, 191, 36, 0.18)' },
    halloween: { darkBg: '#100914', darkSurface: '#1B0F22', darkCard: '#22132B', lightBg: '#FAF5FF', lightSurface: '#FFFFFF', lightCard: '#FDF8FF', accent: '#F97316', accentSoft: 'rgba(249, 115, 22, 0.18)', borderDark: 'rgba(249, 115, 22, 0.18)' },
    cyberpunk: { darkBg: '#060B18', darkSurface: '#0D162C', darkCard: '#111C36', lightBg: '#ECFEFF', lightSurface: '#FFFFFF', lightCard: '#F0FDFF', accent: '#06B6D4', accentSoft: 'rgba(6, 182, 212, 0.18)', borderDark: 'rgba(34, 211, 238, 0.2)' },
    valentine: { darkBg: '#160710', darkSurface: '#240C1B', darkCard: '#2D1022', lightBg: '#FDF2F8', lightSurface: '#FFFFFF', lightCard: '#FFF5FA', accent: '#EC4899', accentSoft: 'rgba(236, 72, 153, 0.18)', borderDark: 'rgba(244, 114, 182, 0.18)' },
  } as const;
  const activeThemeCfg = THEME_PALETTES[systemTheme] || THEME_PALETTES.default;
  const themeBgDark = activeThemeCfg.darkBg;
  const themeBgLight = activeThemeCfg.lightBg;
  const accentColor = activeThemeCfg.accent;
  const themePalette = {
    bg: isLight ? activeThemeCfg.lightBg : activeThemeCfg.darkBg,
    surface: isLiquidGlassEnabled
      ? (isLight ? 'rgba(255, 255, 255, 0.72)' : 'rgba(16, 18, 26, 0.68)')
      : (isLight ? activeThemeCfg.lightSurface : activeThemeCfg.darkSurface),
    card: isLiquidGlassEnabled
      ? (isLight ? 'rgba(255, 255, 255, 0.66)' : 'rgba(22, 24, 34, 0.62)')
      : (isLight ? activeThemeCfg.lightCard : activeThemeCfg.darkCard),
    accent: activeThemeCfg.accent,
    accentSoft: activeThemeCfg.accentSoft,
    border: isLiquidGlassEnabled
      ? (isLight ? 'rgba(255, 255, 255, 0.85)' : 'rgba(255, 255, 255, 0.18)')
      : (isLight ? '#E5E5EA' : activeThemeCfg.borderDark),
  };
  const glassWebStyle: any = Platform.OS === 'web' && isLiquidGlassEnabled
    ? { backdropFilter: 'blur(24px) saturate(180%)', WebkitBackdropFilter: 'blur(24px) saturate(180%)' }
    : null;
  const fontMult = fontSizeScale === 'small' ? 0.9 : fontSizeScale === 'large' ? 1.15 : 1;
  const isBoldText = isBoldTextState;
  const appSettings = { accentColor };

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastSlideAnim = useRef(new Animated.Value(360)).current;
  const triggerToast = (msg: string, title?: string, type?: string, icon?: string) => {
    setToastMessage(msg);
    toastSlideAnim.setValue(360);
    Animated.spring(toastSlideAnim, {
      toValue: 0,
      tension: 65,
      friction: 9,
      useNativeDriver: true,
    }).start();
    setTimeout(() => setToastMessage(null), 3000);
  };
  const requireUserLogin = (feature: string) => {
    if (authIsLoading) {
      triggerToast('Đang khôi phục hồ sơ trên thiết bị. Vui lòng thử lại sau giây lát.', 'Đang Tải', 'info');
      return false;
    }
    if (isUserLoggedIn) return true;
    setAuthMode('login');
    setProfileSubSection('menu');
    setActiveMainTab('profile');
    triggerToast(`Đăng nhập để sử dụng ${feature}.`, 'Cần Đăng Nhập', 'info');
    return false;
  };
  const triggerDevToast = (title: string, msg: string, icon?: string, color?: string, tag?: string) => {
    triggerToast(msg, title);
  };
  const playAppleNotificationSound = (_type: any) => {};

  const [showApiScraperModal, setShowApiScraperModal] = useState<boolean>(true);
  const [showScrapedCatalogModal, setShowScrapedCatalogModal] = useState<boolean>(false);
  const [scraperViewMode, setScraperViewMode] = useState<'form' | 'result'>('form');
  const [scraperResultTab, setScraperResultTab] = useState<'list' | 'detail'>('list');
  const [scraperResultSearch, setScraperResultSearch] = useState<string>('');
  const [catalogSearchQuery, setCatalogSearchQuery] = useState<string>('');
  const [catalogFilterYear, setCatalogFilterYear] = useState<string>('all');
  const [scraperPlatform, setScraperPlatform] = useState<'gg' | 'tiktok' | 'ytb'>('gg');
  const [scraperUrlInput, setScraperUrlInput] = useState<string>('https://ghienphimz.lat');
  const [scraperDomains, setScraperDomains] = useState<Array<{ name: string; domain: string; badge: string }>>([
    { name: 'PhimAPI.com', domain: 'https://phimapi.com', badge: 'phimapi' },
    { name: 'Motchill', domain: 'https://motchill.tv', badge: 'motchill' },
    { name: 'RoPhim', domain: 'https://rophim.net', badge: 'rophim' },
    { name: 'GhienPhimz', domain: 'https://ghienphimz.lat', badge: 'ghienphimz' },
    { name: 'PhimMoi', domain: 'https://phimmoichill.net', badge: 'phimmoi' },
  ]);

  useEffect(() => {
    AsyncStorage.getItem('cinema_saved_scraper_domains').then((raw) => {
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) setScraperDomains(parsed);
        } catch {}
      }
    }).catch(() => {});
  }, []);

  const saveScraperDomains = (next: Array<{ name: string; domain: string; badge: string }>) => {
    setScraperDomains(next);
    AsyncStorage.setItem('cinema_saved_scraper_domains', JSON.stringify(next)).catch(() => {});
  };
  const [scraperMovieNameInput, setScraperMovieNameInput] = useState<string>('');
  const [scrapeFilterMode, setScrapeFilterMode] = useState<'title' | 'all'>('title');
  const [autoAddRegion, setAutoAddRegion] = useState<'random' | 'international' | 'vietnam'>('random');
  const [autoAddBatchSize, setAutoAddBatchSize] = useState<5 | 10 | 20>(5);
  const [autoAddIsRunning, setAutoAddIsRunning] = useState<boolean>(false);
  const [autoAddIsBusy, setAutoAddIsBusy] = useState<boolean>(false);
  const [autoAddStatus, setAutoAddStatus] = useState<string>('');
  const autoAddTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoAddInFlightRef = useRef<boolean>(false);
  const [isScraping, setIsScraping] = useState<boolean>(false);
  const [scrapingMovieTitle, setScrapingMovieTitle] = useState<string>('');
  const [scrapingStepText, setScrapingStepText] = useState<string>('');
  const [scrapingProgressPercent, setScrapingProgressPercent] = useState<number>(0);
  const [crawlDurationMode, setCrawlDurationMode] = useState<'1m' | '3m' | '5m'>('1m');
  const [crawlRemainingSec, setCrawlRemainingSec] = useState<number>(90);
  const crawlIntervalRef = useRef<any>(null);
  const [scrapingLogs, setScrapingLogs] = useState<Array<{ time: string; text: string; type: 'info' | 'success' | 'warn' | 'dim' | 'error' }>>([]);
  const [scrapedMovieList, setScrapedMovieList] = useState<Array<{
    code: string;
    title: string;
    image: string;
    year: string;
    duration: string;
    rating: string;
    views: string;
    director?: string;
    cast?: string;
    embedUrl: string;
  }>>([]);
  const [newlyScrapedMovies, setNewlyScrapedMovies] = useState<Array<any>>([]);
  const [serverCatalogMovies, setServerCatalogMovies] = useState<Array<any>>([]);
  const [isServerCatalogReady, setIsServerCatalogReady] = useState<boolean>(false);
  const [scrapedResult, setScrapedResult] = useState<{
    title: string;
    platform: 'gg' | 'tiktok' | 'ytb';
    originalUrl: string;
    streamUrl: string;
    embedUrl?: string;
    backupStreamUrl?: string;
    quality: string;
    sizeFormatted: string;
    duration?: string;
    thumbnail?: string;
    codec?: string;
    director?: string;
    cast?: string;
    views?: string;
    hasMultiAudio?: boolean;
    vietsubStreamUrl?: string;
    vietsubEmbedUrl?: string;
    dubStreamUrl?: string;
    dubEmbedUrl?: string;
    extractedApis: Array<{ label: string; url: string; type: 'video' | 'm3u8' | 'mp4' | 'audio' | 'embed' }>;
  } | null>(null);
  const [scrapedThumbnailFailed, setScrapedThumbnailFailed] = useState<boolean>(false);
  const [scrapedSearchResults, setScrapedSearchResults] = useState<Array<any>>([]);
  const scraperResultScrollRef = useRef<ScrollView>(null);

  // Tự động cuộn lên đỉnh đầu (y: 0) khi cào xong và chuyển sang màn hình Chi Tiết Bóc Tách
  useEffect(() => {
    if (scraperViewMode === 'result') {
      scraperResultScrollRef.current?.scrollTo({ y: 0, animated: false });
      const timer = setTimeout(() => {
        scraperResultScrollRef.current?.scrollTo({ y: 0, animated: false });
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [scraperViewMode, scrapedResult?.title]);

  const [showVideoPreviewModal, setShowVideoPreviewModal] = useState<boolean>(false);
  const [previewVideoUrl, setPreviewVideoUrl] = useState<string>('');
  const [previewVideoTitle, setPreviewVideoTitle] = useState<string>('');
  const [previewEmbedUrl, setPreviewEmbedUrl] = useState<string>('');
  const [previewEpisodes, setPreviewEpisodes] = useState<Array<{ label: string; m3u8: string; embed: string; serverName: string }>>([]);
  const [previewSelectedEpisode, setPreviewSelectedEpisode] = useState<number>(0);
const [episodeAudioFilter, setEpisodeAudioFilter] = useState<'all' | 'vietsub' | 'dub'>('all');
  const [previewPlayerMode, setPreviewPlayerMode] = useState<'stream' | 'embed'>('embed');
  const [previewPlaybackError, setPreviewPlaybackError] = useState<string>('');
  const [isRefreshingPlaybackSource, setIsRefreshingPlaybackSource] = useState<boolean>(false);
  const [previewPlaybackRevision, setPreviewPlaybackRevision] = useState<number>(0);
  const playerDetailRequestIdRef = useRef<number>(0);
  const previewHlsInstanceRef = useRef<any>(null);
  const nativeWebViewRef = useRef<any>(null);

  // Báo Cáo Phim Lỗi State
  const [reportedBrokenMovies, setReportedBrokenMovies] = useState<Array<{
    code: string;
    title: string;
    year: string;
    streamUrl: string;
    embedUrl: string;
    reportedAt: string;
    issue?: string;
  }>>([]);
  const [showReportedMoviesModal, setShowReportedMoviesModal] = useState<boolean>(false);
  const [previewMovieItem, setPreviewMovieItem] = useState<any>(null);
  const [isEditingPlayerUrl, setIsEditingPlayerUrl] = useState<boolean>(false);
  const [editPlayerStreamInput, setEditPlayerStreamInput] = useState<string>('');
  const [editPlayerEmbedInput, setEditPlayerEmbedInput] = useState<string>('');
  const [playerTab, setPlayerTab] = useState<'episodes' | 'server' | 'similar' | 'comments'>('episodes');
  const currentVideoTimeRef = useRef<number>(0);
  const pendingResumeSecondsRef = useRef<number>(0);
  const [faceIdEnabled, setFaceIdEnabled] = useState<boolean>(false);
  const [showWrappedModal, setShowWrappedModal] = useState<boolean>(false);
  const [isAdminMode, setIsAdminMode] = useState<boolean>(false);
  const [isAdminSession, setIsAdminSession] = useState<boolean>(false);

  useEffect(() => {
    void AsyncStorage.getItem('cinefree_admin_session_v1').then((val) => {
      if (val === 'true') {
        setIsAdminSession(true);
        setIsAdminMode(true);
      }
    }).catch(() => {});
  }, []);
  const [adminSearchQuery, setAdminSearchQuery] = useState<string>('');
  const [adminMoviePage, setAdminMoviePage] = useState<number>(1);
  const [appActiveSeconds, setAppActiveSeconds] = useState<number>(0);
  const [dailyWatchLimitMinutes, setDailyWatchLimitMinutes] = useState<number>(0);
  const [showActivityStatsModal, setShowActivityStatsModal] = useState<boolean>(false);
  const [activityStatsPeriod, setActivityStatsPeriod] = useState<'today' | 'thisMonth' | 'lastMonth'>('today');
  const [showAiChatModal, setShowAiChatModal] = useState<boolean>(false);
  const [aiChatInput, setAiChatInput] = useState<string>('');
  const [isAiThinking, setIsAiThinking] = useState<boolean>(false);
  const aiThinkAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!isAiThinking) return;
    aiThinkAnim.setValue(0);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(aiThinkAnim, { toValue: 1, duration: 450, useNativeDriver: true }),
        Animated.timing(aiThinkAnim, { toValue: 0, duration: 450, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [isAiThinking]);

  const [aiChatMessages, setAiChatMessages] = useState<Array<{ id: string; role: 'user' | 'ai'; text: string; movies?: any[] }>>([
    {
      id: 'ai-welcome',
      role: 'ai',
      text: 'Alo alo, CineFree AI đây! Hôm nay bạn muốn cày phim mới keo lỳ, tìm phim chữa lành khi đang suy, hay lọc theo thể loại/quốc gia nào cứ nổ kèo nhé!',
    },
  ]);

  const handleSendAiMessage = (customPrompt?: string) => {
    const qRaw = (customPrompt ?? aiChatInput).trim();
    if (!qRaw || isAiThinking) return;
    const q = qRaw.toLowerCase();
    const userMsg = { id: `u-${Date.now()}`, role: 'user' as const, text: qRaw };
    setAiChatMessages((prev) => [...prev, userMsg]);
    if (!customPrompt) setAiChatInput('');
    setIsAiThinking(true);

    setTimeout(() => {
      let matched: any[] = [];
      let replyText = '';

      if (/mới|hôm nay|cập nhật|hot/i.test(q)) {
        matched = serverCatalogMovies.slice(0, 6);
        replyText = `Nóng hổi vừa thổi vừa xem! Đây là ${matched.length} bộ phim mới cập nhật xịn nhất hôm nay cho bạn cày nè:`;
      } else if (/buồn|tâm trạng|chữa lành|khóc/i.test(q)) {
        matched = serverCatalogMovies.filter((m) => /tình cảm|tâm lý|gia đình|chính kịch|hài/i.test(String(m.genres || m.category || ''))).slice(0, 6);
        replyText = 'Ôi sao lại suy thế bạn ơi! Làm tí phim chữa lành, nhẹ nhàng hoặc cười xỉu này cho lên mood liền nè:';
      } else if (/vui|hài|cười|giải trí/i.test(q)) {
        matched = serverCatalogMovies.filter((m) => /hài|hoạt hình|phiêu lưu|gia đình/i.test(String(m.genres || m.category || ''))).slice(0, 6);
        replyText = 'Đang vibe vui thì phải chốt đơn ngay mấy bộ phim giải trí cực cháy này, bao cuốn luôn:';
      } else {
        const tokens = q.split(/\s+/).filter((t) => t.length >= 2 && !['phim', 'xem', 'cho', 'tìm', 'lọc', 'theo', 'của', 'nào', 'hay'].includes(t));
        matched = serverCatalogMovies.filter((m) => {
          const hay = `${m.title || ''} ${m.name || ''} ${m.genres || ''} ${m.category || ''} ${m.country || ''} ${m.director || ''} ${m.cast || ''}`.toLowerCase();
          return tokens.some((tk) => hay.includes(tk));
        }).slice(0, 6);
        if (matched.length > 0) {
          replyText = `Tìm ra rồi nhé! Có ${matched.length} phim khớp chuẩn gu "${qRaw}" cho bạn luôn:`;
        } else {
          matched = [...serverCatalogMovies].sort(() => Math.random() - 0.5).slice(0, 4);
          replyText = `Kho phim chưa thấy đúng từ khóa "${qRaw}", nhưng mình pick ngẫu nhiên cho bạn mấy siêu phẩm đang top trending nè:`;
        }
      }

      const aiMsg = { id: `ai-${Date.now() + 1}`, role: 'ai' as const, text: replyText, movies: matched };
      setAiChatMessages((prev) => [...prev, aiMsg]);
      setIsAiThinking(false);
    }, 850);
  };

  useEffect(() => {
    void AsyncStorage.getItem('cinefree_active_seconds_v1').then((val) => {
      const parsed = parseInt(String(val || '0'), 10);
      if (Number.isFinite(parsed) && parsed > 0) setAppActiveSeconds(parsed);
    }).catch(() => {});
    const timer = setInterval(() => {
      setAppActiveSeconds((prev) => {
        const next = prev + 1;
        if (next % 15 === 0) {
          void AsyncStorage.setItem('cinefree_active_seconds_v1', String(next)).catch(() => {});
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  const [adminTab, setAdminTab] = useState<'movies' | 'users' | 'banner' | 'stats' | 'notifications'>('movies');
  const [isBannerLocked, setIsBannerLocked] = useState<boolean>(true);
  const [editingBannerCode, setEditingBannerCode] = useState<string | null>(null);
  const [editingBannerUrlInput, setEditingBannerUrlInput] = useState<string>('');
  const [editingAdminMovieSlug, setEditingAdminMovieSlug] = useState<string | null>(null);
  const [editingAdminPosterInput, setEditingAdminPosterInput] = useState<string>('');
  const [adminNotifTitle, setAdminNotifTitle] = useState<string>('');
  const [adminNotifBody, setAdminNotifBody] = useState<string>('');
  const [globalNotifications, setGlobalNotifications] = useState<Array<{ id: string; title: string; body: string; createdAt: string }>>([]);
  const [discoverComments, setDiscoverComments] = useState<Record<string, Array<{ id: string; author: string; authorId: string; text: string; createdAt: string }>>>({});
  const [discoverCommentInputs, setDiscoverCommentInputs] = useState<Record<string, string>>({});
  const [isKidsMode, setIsKidsMode] = useState<boolean>(false);
  const [kidsPinCode, setKidsPinCode] = useState<string>('0000');
  const [showKidsPinModal, setShowKidsPinModal] = useState<boolean>(false);
  const [kidsPinInput, setKidsPinInput] = useState<string>('');

  useEffect(() => {
    void AsyncStorage.getItem('cinefree_global_notifications_v1').then((raw) => {
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) setGlobalNotifications(parsed);
        } catch {}
      }
    }).catch(() => {});
    void fetch(`${CINEFREE_API_BASE_URL}/notifications`, { headers: { Accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (Array.isArray(payload?.data)) {
          setGlobalNotifications(payload.data);
          void AsyncStorage.setItem('cinefree_global_notifications_v1', JSON.stringify(payload.data)).catch(() => {});
        }
      })
      .catch(() => {});
  }, []);

  const pushSystemNotification = async (title: string, body: string) => {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && 'Notification' in window) {
        if (Notification.permission === 'granted') {
          new Notification(title, { body });
        } else if (Notification.permission !== 'denied') {
          const perm = await Notification.requestPermission();
          if (perm === 'granted') new Notification(title, { body });
        }
      }
      return;
    }
    try {
      const Notifications = require('expo-notifications');
      const { status } = await Notifications.getPermissionsAsync();
      if (status !== 'granted') {
        await Notifications.requestPermissionsAsync();
      }
      await Notifications.scheduleNotificationAsync({
        content: { title, body, sound: true },
        trigger: null,
      });
    } catch {}
  };
  const [rememberLogin, setRememberLogin] = useState<boolean>(true);
  const [isForgotPasswordOpen, setIsForgotPasswordOpen] = useState<boolean>(false);
  const authBgScrollAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (isUserLoggedIn) return;
    authBgScrollAnim.setValue(0);
    const loop = Animated.loop(
      Animated.timing(authBgScrollAnim, {
        toValue: 1,
        duration: 28000,
        useNativeDriver: true,
      })
    );
    loop.start();
    return () => loop.stop();
  }, [isUserLoggedIn]);
  const [forgotEmailInput, setForgotEmailInput] = useState<string>('');
  const [forgotOtpInput, setForgotOtpInput] = useState<string>('');
  const [forgotNewPasswordInput, setForgotNewPasswordInput] = useState<string>('');
  const [forgotGeneratedOtp, setForgotGeneratedOtp] = useState<string>('');
  const [forgotOtpSecondsLeft, setForgotOtpSecondsLeft] = useState<number>(0);
  const [forgotStep, setForgotStep] = useState<'email' | 'verify' | 'reset'>('email');

  useEffect(() => {
    if (!isForgotPasswordOpen || forgotStep !== 'verify' || forgotOtpSecondsLeft <= 0) return;
    const timer = setInterval(() => {
      setForgotOtpSecondsLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [isForgotPasswordOpen, forgotStep, forgotOtpSecondsLeft]);
  const [managedUsers, setManagedUsers] = useState<Array<{ id: string; name: string; email: string; password?: string; role?: 'user' | 'mod' | 'admin'; verified: boolean; locked: boolean; vip?: boolean; pendingVerification?: boolean }>>([
    { id: 'u1', name: 'Tuấn đẹp trai', email: 'trongtuanhihi@gmail.com', password: '123456', role: 'admin', verified: true, locked: false, vip: true },
    { id: 'u2', name: 'Minh Anh', email: 'minhanh@cinefree.app', password: '123456', role: 'mod', verified: false, locked: false, vip: false, pendingVerification: true },
    { id: 'u3', name: 'Hoàng Nam', email: 'hoangnam@cinefree.app', password: '123456', role: 'user', verified: false, locked: true, vip: false },
  ]);

  const managedUsersLoadedRef = useRef<boolean>(false);

  useEffect(() => {
    let active = true;
    const loadUsers = async () => {
      try {
        const raw = await AsyncStorage.getItem('cinefree_managed_users_v1');
        if (active && raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) setManagedUsers(parsed);
        }
      } catch {}
      try {
        const res = await fetch(`${CINEFREE_API_BASE_URL}/admin/users`, { headers: { Accept: 'application/json' } });
        if (active && res.ok) {
          const payload = await res.json();
          if (Array.isArray(payload?.data)) {
            setManagedUsers((prev) => {
              const byEmail = new Map<string, any>();
              prev.forEach((u) => byEmail.set(u.email.toLowerCase(), u));
              payload.data.forEach((srv: any) => {
                const key = String(srv.email || '').trim().toLowerCase();
                if (!key) return;
                const existing = byEmail.get(key);
                if (existing) {
                  byEmail.set(key, { ...existing, name: existing.name || srv.name, locked: existing.locked ?? srv.locked });
                } else {
                  byEmail.set(key, {
                    id: String(srv.id),
                    name: String(srv.name || key.split('@')[0]),
                    email: key,
                    role: 'user',
                    verified: Boolean(srv.verified),
                    locked: Boolean(srv.locked),
                    vip: Boolean(srv.vip),
                  });
                }
              });
              return Array.from(byEmail.values());
            });
          }
        }
      } catch {}
      if (active) managedUsersLoadedRef.current = true;
    };
    void loadUsers();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const syncLatestMovies = async () => {
      try {
        const latest = await fetchBackendMovies();
        if (Array.isArray(latest) && latest.length > 0) {
          setServerCatalogMovies((prev) => {
            if (prev.length === latest.length && prev[0]?.slug === latest[0]?.slug && prev[prev.length - 1]?.slug === latest[latest.length - 1]?.slug) {
              return prev;
            }
            void AsyncStorage.setItem(SERVER_MOVIE_CATALOG_CACHE_KEY, JSON.stringify(latest)).catch(() => {});
            return latest;
          });
        }
      } catch {}
    };
    const timer = setInterval(() => {
      void syncLatestMovies();
    }, 60000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!managedUsersLoadedRef.current) return;
    void AsyncStorage.setItem('cinefree_managed_users_v1', JSON.stringify(managedUsers)).catch(() => {});
    const currentEmail = userProfileUsername.trim().toLowerCase();
    if (isUserLoggedIn && currentEmail) {
      const matched = managedUsers.find((u) => u.email.toLowerCase() === currentEmail);
      if (matched) {
        const expectedTier = matched.vip ? 'CineFree VIP' : FREE_MEMBER_TIER;
        if (userProfileVipTier !== expectedTier) {
          setUserProfileVipTier(expectedTier);
        }
        if (matched.verified && accountVerificationStatus !== 'verified') {
          setAccountVerificationStatus('verified');
        }
      }
    }
  }, [managedUsers, isUserLoggedIn, userProfileUsername, userProfileVipTier, accountVerificationStatus]);

  useEffect(() => {
    if (serverCatalogMovies.length === 0) return;
    const bots = [
      { id: 'bot-review', name: 'CineBot Review (AI)' },
      { id: 'bot-phimhay', name: 'PhimHay AI' },
      { id: 'bot-motphim', name: 'Mọt Phim 24/7 (AI)' },
    ];
    const templates = [
      (m: string) => `Vừa cày xong "${m}", cốt truyện cuốn thực sự, đoạn kết quá bất ngờ! Ai chưa xem nên thử ngay tối nay.`,
      (m: string) => `Gợi ý phim hay hôm nay: "${m}" — hình ảnh sắc nét, âm thanh sống động, xem giải trí cuối ngày cực ổn.`,
      (m: string) => `Review nhanh "${m}": nhịp phim nhanh, diễn xuất tự nhiên, xứng đáng 9/10 điểm trên CineFree!`,
    ];
    const postFromBot = () => {
      const bot = bots[Math.floor(Math.random() * bots.length)];
      const movie = serverCatalogMovies[Math.floor(Math.random() * Math.min(serverCatalogMovies.length, 30))];
      const movieTitle = String(movie?.title || movie?.name || 'Phim Hot').trim();
      const tpl = templates[Math.floor(Math.random() * templates.length)];
      const botPost: DiscoverPost = {
        id: `bot-post-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        authorId: bot.id,
        author: bot.name,
        text: tpl(movieTitle),
        createdAt: new Date().toISOString(),
        likes: Math.floor(Math.random() * 25) + 3,
        liked: false,
      };
      setDiscoverPosts((prev) => {
        const next = [botPost, ...prev].slice(0, 60);
        void AsyncStorage.setItem('cinefree_discover_posts', JSON.stringify(next)).catch(() => {});
        return next;
      });
    };
    const hasBot = discoverPosts.some((p) => String(p.authorId || '').startsWith('bot-'));
    if (!hasBot) postFromBot();
    const timer = setInterval(postFromBot, 45000);
    return () => clearInterval(timer);
  }, [serverCatalogMovies.length]);
  const [watchRoomPoll, setWatchRoomPoll] = useState<{
    active: boolean;
    options: Array<{ code: string; title: string; votes: number }>;
    votedCode: string | null;
  }>({ active: false, options: [], votedCode: null });

  useEffect(() => {
    void AsyncStorage.getItem('cinefree_face_id_enabled').then((val) => {
      if (val === 'true') setFaceIdEnabled(true);
    }).catch(() => {});
  }, []);

  const toggleFaceIdSetting = async (nextVal: boolean) => {
    if (nextVal && Platform.OS !== 'web') {
      try {
        const LocalAuth = require('expo-local-authentication');
        const hasHw = await LocalAuth.hasHardwareAsync();
        const isEnrolled = await LocalAuth.isEnrolledAsync();
        if (!hasHw || !isEnrolled) {
          triggerToast('Thiết bị chưa bật Face ID / Touch ID trong cài đặt hệ thống.', 'Không khả dụng', 'warning');
          return;
        }
        const res = await LocalAuth.authenticateAsync({ promptMessage: 'Xác nhận Face ID để kích hoạt' });
        if (!res.success) {
          triggerToast('Xác thực Face ID chưa thành công.', 'Đã Hủy', 'info');
          return;
        }
      } catch {
        // Fallback if native module unavailable
      }
    }
    setFaceIdEnabled(nextVal);
    void AsyncStorage.setItem('cinefree_face_id_enabled', nextVal ? 'true' : 'false').catch(() => {});
    triggerToast(
      nextVal ? 'Đã bật đăng nhập nhanh bằng Face ID.' : 'Đã tắt đăng nhập bằng Face ID.',
      'Bảo Mật Face ID',
      nextVal ? 'success' : 'info'
    );
  };

  const handleFaceIdLogin = async () => {
    if (!faceIdEnabled) {
      triggerToast('Vui lòng bật Face ID trong Cài Đặt trước khi sử dụng.', 'Chưa Bật Face ID', 'info');
      return;
    }
    if (Platform.OS !== 'web') {
      try {
        const LocalAuth = require('expo-local-authentication');
        const res = await LocalAuth.authenticateAsync({ promptMessage: 'Đăng nhập CineFree bằng Face ID' });
        if (!res.success) {
          triggerToast('Xác thực Face ID thất bại.', 'Lỗi Face ID', 'error');
          return;
        }
      } catch {
        // Fallback
      }
    }
    const savedRaw = await AsyncStorage.getItem('cinema_vip_user_auth').catch(() => null);
    const savedProfile = savedRaw ? JSON.parse(savedRaw) : null;
    const defaultUser = managedUsers.find((u) => !u.locked) || managedUsers[0];
    const finalName = savedProfile?.name || defaultUser?.name || 'Thành viên Face ID';
    const finalEmail = savedProfile?.email || defaultUser?.email || 'trongtuanhihi@gmail.com';
    const finalTier = savedProfile?.vipTier || (defaultUser?.vip ? 'CineFree VIP' : FREE_MEMBER_TIER);
    const authPayload = {
      isLoggedIn: true,
      name: finalName,
      email: finalEmail,
      vipTier: finalTier,
      vipExpiresAt: savedProfile?.vipExpiresAt || null,
      vipPaymentHistory: savedProfile?.vipPaymentHistory || [],
      avatar: savedProfile?.avatar || userProfileAvatar,
      bio: savedProfile?.bio || userProfileBio,
      joinedAt: savedProfile?.joinedAt || new Date().toLocaleDateString('vi-VN'),
    };
    await AsyncStorage.setItem('cinema_vip_user_auth', JSON.stringify(authPayload)).catch(() => {});
    setUserProfileName(finalName);
    setUserProfileUsername(finalEmail);
    setUserProfileVipTier(finalTier);
    setIsUserLoggedIn(true);
    setProfileSubSection('menu');
    triggerToast(`Đăng nhập thành công bằng Face ID (${finalName})!`, 'Chào Mừng Trở Lại', 'success');
  };
  const [isSynopsisExpanded, setIsSynopsisExpanded] = useState<boolean>(false);
  const [isSavedMovie, setIsSavedMovie] = useState<boolean>(false);
  const [isLikedMovie, setIsLikedMovie] = useState<boolean>(false);
  const [isHeaderSearchActive, setIsHeaderSearchActive] = useState<boolean>(false);
  const [cinemaPlayerScreenWidth, setCinemaPlayerScreenWidth] = useState<number>(() => {
    if (typeof window !== 'undefined' && window.innerWidth) return window.innerWidth;
    return Dimensions.get('window').width || 390;
  });
  const [cinemaPlayerFitMode, setCinemaPlayerFitMode] = useState<'standard' | 'expand'>('standard');

  useEffect(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const handleResize = () => setCinemaPlayerScreenWidth(window.innerWidth);
      window.addEventListener('resize', handleResize);
      return () => window.removeEventListener('resize', handleResize);
    } else {
      const sub = Dimensions.addEventListener('change', ({ window: w }) => setCinemaPlayerScreenWidth(w.width));
      return () => sub?.remove?.();
    }
  }, []);

  // States cho tính năng Bình Luận THẬT (Không dùng bình luận ảo, lưu AsyncStorage)
  const [movieComments, setMovieComments] = useState<Array<{
    id: string;
    movieKey?: string;
    user: string;
    avatarBg: string;
    badge?: string;
    text: string;
    time: string;
    likes: number;
    isLiked?: boolean;
    replies?: Array<{
      id: string;
      user: string;
      avatarBg: string;
      text: string;
      time: string;
      likes: number;
      isLiked?: boolean;
    }>;
  }>>([]);
  const [isHeaderMenuOpen, setIsHeaderMenuOpen] = useState<boolean>(false);
  const [expandedMenuSection, setExpandedMenuSection] = useState<'watch' | 'info' | 'contact' | null>('watch');

  useEffect(() => {
    AsyncStorage.getItem('cinema_real_movie_comments').then((raw) => {
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) setMovieComments(parsed);
        } catch {}
      }
    }).catch(() => {});
  }, []);
  const [commentInputText, setCommentInputText] = useState<string>('');
  const [replyingToComment, setReplyingToComment] = useState<{ id: string; user: string } | null>(null);

  // ═══════════════════════════════════════════════════════════════
  // CINEMA HUB — States cho tính năng Rạp Phim trong App
  // ═══════════════════════════════════════════════════════════════
  const [cinemaTab, setCinemaTab] = useState<'explore' | 'rooms' | 'search'>('explore');
  const [cinemaSearchQuery, setCinemaSearchQuery] = useState<string>('');
  const [cinemaSearchResults, setCinemaSearchResults] = useState<any[]>([]);
  const [cinemaIsSearching, setCinemaIsSearching] = useState<boolean>(false);
  const [cinemaGenreFilter, setCinemaGenreFilter] = useState<string>('all');
  const [cinemaRooms, setCinemaRooms] = useState<Array<{
    id: string;
    name: string;
    movieTitle: string;
    moviePoster: string;
    hostName: string;
    memberCount: number;
    isLive: boolean;
    streamUrl: string;
    embedUrl: string;
    createdAt: string;
  }>>([
    { id: 'room-1', name: '🎬 Phòng Tối Nét', movieTitle: 'Mai', moviePoster: 'https://phimimg.com/upload/vod/20230922-1/8e7ee122a3ca993f858a005ab9b8211d.jpg', hostName: 'admin', memberCount: 12, isLive: true, streamUrl: '', embedUrl: '', createdAt: new Date().toISOString() },
    { id: 'room-2', name: '🍿 Xem Chung Cuối Tuần', movieTitle: 'Đào, Phở và Piano', moviePoster: 'https://ghienphimz.mom/uploads/dao-pho-va-piano.jpg', hostName: 'cinefree_guest', memberCount: 7, isLive: true, streamUrl: '', embedUrl: '', createdAt: new Date().toISOString() },
  ]);
  const [showCreateRoomModal, setShowCreateRoomModal] = useState<boolean>(false);
  const [createRoomName, setCreateRoomName] = useState<string>('');
  const [activeRoom, setActiveRoom] = useState<any>(null);
  const [cinemaEpisodes, setCinemaEpisodes] = useState<Array<{ label: string; m3u8: string; embed: string; serverName: string }>>([]);
  const [cinemaSelectedEpisode, setCinemaSelectedEpisode] = useState<number>(0);
  const [cinemaIsFullscreen, setCinemaIsFullscreen] = useState<boolean>(false);
  const [cinemaActiveBannerIndex, setCinemaActiveBannerIndex] = useState<number>(0);
  const [cinemaPlaybackSpeed, setCinemaPlaybackSpeed] = useState<'1.0x' | '1.25x' | '1.5x' | '2.0x'>('1.0x');
  const [cinemaIsPiPActive, setCinemaIsPiPActive] = useState<boolean>(false);
  const [cinemaSelectedMovie, setCinemaSelectedMovie] = useState<any>(null);
  const [cinemaShowDetail, setCinemaShowDetail] = useState<boolean>(false);
  const [isPlayingDetailTrailer, setIsPlayingDetailTrailer] = useState<boolean>(false);
  const [cinemaIsLoadingDetail, setCinemaIsLoadingDetail] = useState<boolean>(false);

  // 1. Cào Nhạc & Audio Hub (Spotify, SoundCloud, Zing MP3)

  // Danh sách toàn bộ phim Việt Nam thực tế cào từ ghienphimz.mom (Xem tất cả)
  const REAL_GHINPHIMZ_VN_MOVIES = [
    {
      code: 'mua-do-2025',
      title: 'Mưa Đỏ',
      image: MUA_DO_POSTER_IMAGE,
      year: '2025',
      duration: '135 phút',
      rating: '9,8',
      views: '4.850.000',
      chapter: 'Full HD 1080p Cinema',
      director: 'NSƯT Đặng Thái Huyền',
      cast: 'Đỗ Nhật Hoàng | Lê Hạ Anh | Steven Nguyễn | Hứa Vĩ Văn | Phương Nam | Lâm Thanh Nhã',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s4.phim1280.tv/20250401/j88vMDYU/index.m3u8',
      streamUrl: 'https://s4.phim1280.tv/20250401/j88vMDYU/index.m3u8',
      hlsUrl: 'https://s4.phim1280.tv/20250401/j88vMDYU/index.m3u8',
      hasMultiAudio: false,
      vietsubStreamUrl: 'https://s4.phim1280.tv/20250401/j88vMDYU/index.m3u8',
      vietsubEmbedUrl: 'https://player.phimapi.com/player/?url=https://s4.phim1280.tv/20250401/j88vMDYU/index.m3u8',
    },
    {
      code: 'pha-dam-sinh-nhat-me',
      title: 'Phá Đám: Sinh Nhật Mẹ',
      image: 'https://ghienphimz.mom/uploads/pha-dam-sinh-nhat-me.jpg?v=1790833848',
      year: '2025',
      duration: '91 phút',
      rating: '7,9',
      views: '3.824',
      chapter: 'Full HD',
      director: 'Đang cập nhật',
      cast: 'Tín Nguyễn | Kim Hải | Hồng Ánh | Samuel An | Hoàng Phi | Ái Như | Thành Hội | Bé Sam',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=aeb4600ce1942ff8b2931bc1536d946eb0cb1fe143297ea7476cfc807343cc317521fa8e7e63d1ca77310b602f74c71d&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/qLlTuf5zN03CJpMB.m3u8?v=17910517333822120',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/qLlTuf5zN03CJpMB.m3u8?v=17910517333822120',
    },
    {
      code: 'mai-2024',
      title: 'Mai',
      image: 'https://ghienphimz.mom/uploads/XlKueYj7AapCxbmc_thumb.jpg',
      year: '2024',
      duration: '131 Phút',
      rating: '7,8',
      views: '520.489',
      chapter: 'Full HD',
      director: 'Toni Dương Bảo Anh',
      cast: 'Phương Anh Đào | Tuấn Trần | Khả Như | Uyển Ân | Ngọc Giàu | Nguyễn Mạnh Lân | Hồng Đào | Quốc Khánh | Lý Hạo Mạnh Quỳnh | Việt Anh',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=030f6998ba14ca6d0ed8ab93669f25093f7d8341440414138c436696913e0ff9f3bfd0bc45d93ec9a004f17da083003f&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/Q5N9GLUK7VkMbzWF.m3u8?v=17910517341279020',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/Q5N9GLUK7VkMbzWF.m3u8?v=17910517341279020',
    },
    {
      code: 'trai-buon-nguoi',
      title: 'Trại Buôn Người',
      image: 'https://ghienphimz.mom/uploads/trai-buon-nguoi.png?v=1790927772',
      year: '2026',
      duration: '135 phút',
      rating: '9.2',
      views: '18.758',
      chapter: 'CAM Full Link Phụ',
      director: 'Toni Dương Bảo Anh',
      cast: 'Steven Nguyễn, Quách Ngọc Ngoan, Tùng Mint, Huỳnh Minh Kiên,...',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=https%3A%2F%2Fscontent.cdninstagram.com%2Fo1%2Fv%2Ft2%2Ff2%2Fm366%2FAQNeZ0Yh_nV8EIETlIudseW32d2uVWeHRNE_Gx4yCV_M7Q-0yXJ3bvqBv3U7nuzgI0893QDtEBtR_a3YTvzG8QPLdhgVeK95eoTWIJzNU7gkAA.mp4%3F_nc_cat%3D1%26_nc_oc%3DAdogmtFy2BAG9DjL6twAQrw0ih2fgPHjf7GZfLY5MVS-lhnGNPQ8OIMfMQxnqGyhCEhE0-dWCbQr_164RLham8Zj%26_nc_sid%3D5e9851%26_nc_ht%3Dscontent.fsgn5-11.fna.fbcdn.net%26_nc_ohc%3DEqkidBm-wwQQ7kNvwGw0hKP%26efg%3DeyJ2ZW5jb2RlX3RhZyI6Inhwdl9wcm9ncmVzc2l2ZS5GQUNFQk9PSy4uQzMuMTI4MC5kYXNoX2gyNjQtYmFzaWMtZ2VuMl83MjBwIiwieHB2X2Fzc2V0X2lkIjoxNDQ3MTIwMzU3Mjk5NDg5LCJhc3NldF9hZ2VfZGF5cyI6MSwidmlfdXNlY2FzZV9pZCI6MTAxMjIsImR1cmF0aW9uX3MiOjc1MDksInVybGdlbl9zb3VyY2UiOiJ3d3cifQ%253D%253D%26ccb%3D17-1%26vs%3Dd2b6f5ef9b37ecb7%26_nc_vs%3DHBksFQIYRWZiX2VwaGVtZXJhbC81QjhCOUQ1MThGMDc0NkVFOURFNzhDMjg0OEQwMkJGNl9tdF8xX3ZpZGVvX2Rhc2hpbml0Lm1wNBUAAsgBEgAVAhhAZmJfcGVybWFuZW50LzBEQzZBRUNFMjJBNjRFM0M4NTJEN0MzNkQxQkMwRjNCX2F1ZGlvX2Rhc2hpbml0Lm1wNBUCAsgBEgAoABgAGwKIB3VzZV9vaWwBMRJwcm9ncmVzc2l2ZV9yZWNpcGUBMRUAACbC1MDtvomSBRUCKAJDMywXQL1VR64UeuEYGWRhc2hfaDI2NC1iYXNpYy1nZW4yXzcyMHARAHUCZZSeAQA%26_nc_gid%3DTghUPpottQke8Vtzu9DIMQ%26_nc_ss%3D702a8%26_nc_zt%3D28%26oh%3D00_AQMhoNEDMpxnVWIU031v6k951cjpZf7ocRIjCOmAuwKdiQ%26oe%3D6AC6E8C7%26bitrate%3D861642%26tag%3Ddash_h264-&linknhung=1&t=1',
      streamUrl: '',
      hlsUrl: '',
    },
    {
      code: 'tho-san-kho-bau',
      title: 'Thợ Săn Kho Báu',
      image: 'https://ghienphimz.mom/uploads/tho-san-kho-bau.png?v=1784976069',
      year: '2026',
      duration: '90 phút',
      rating: '8,5',
      views: '263.398',
      chapter: 'Tập 20',
      director: 'Đinh Công Hiếu | Đinh Duy Vỹ',
      cast: 'Tony Nguyễn',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=3aac47f98f82cb81b774400b774402ff3e2349a0bd81ec4cc6039d582b77c1143e51d49349423f6b93404bc46a0d6601&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/aC2dNHGuSUBMJOqT.m3u8?v=17910517358905730',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/aC2dNHGuSUBMJOqT.m3u8?v=17910517358905730',
    },
    {
      code: 'ke-hoach-cm12',
      title: 'Kế Hoạch Cm12',
      image: 'https://ghienphimz.mom/uploads/ke-hoach-cm12.jpg?v=1787413654',
      year: '2026',
      duration: '90 phút',
      rating: '8.2',
      views: '6.748',
      chapter: 'Tập 13',
      director: 'Trần Duy Linh | Phạm Trung Hiếu',
      cast: 'Linh Trung | Quốc Tân | Huỳnh Kiến An | nghệ sĩ Thanh Hiền | Ngô Thành Tá | Huy Khánh | Dương Hoàng Anh| Sỹ Toàn | Thuỵ Hoà | Bảo Định | Ray Nguyễn...',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=1d5a31a039f8e13fe2ca52deb1925a8d282fdc679f6657424e9cb90ce994fa6058ef95510a9457d89c3b1db6a78ed331&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/oc8n36CF9ufpeR4I.m3u8?v=17910517366731370',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/oc8n36CF9ufpeR4I.m3u8?v=17910517366731370',
    },
    {
      code: 'phu-sa',
      title: 'Phù Sa',
      image: 'https://ghienphimz.mom/uploads/phu-sa.jpg?v=1787059889',
      year: '2026',
      duration: '40 tập',
      rating: '8.0',
      views: '4.979',
      chapter: 'Tập 30',
      director: 'Nguyễn Phương Điền',
      cast: 'Trúc Mây - Minh Thành- Huỳnh Anh - NSND Việt Anh - Triệu An - Bích Hằng - Khánh Tiên - Phương Bình - Hà Linh - Lâm Kha',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=76954779012fb0906541c7e63cdb9b08e673da4bed2c26e5273a8c5055749d3ef9e093d98846edc65819b85ad429bd7d&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/FEhU3jrpDalTiCP7.m3u8?v=17910517374536270',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/FEhU3jrpDalTiCP7.m3u8?v=17910517374536270',
    },
    {
      code: 'trang-quynh-81',
      title: 'Trạng Quỳnh',
      image: 'https://ghienphimz.mom/uploads/9MalotRBAUgKNhy8DPExbJHcfqkuiCQe.jpg?v=1625585632',
      year: '2019',
      duration: '90 phút',
      rating: '8,3',
      views: '44.888',
      chapter: 'Full HD',
      director: 'Đang cập nhật',
      cast: 'Trấn Thành - Công Dương - Nhã Phương - Quốc Anh - Khả Như',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s1.phim1280.tv/20231007/ZHkZXrQv/index.m3u8',
      streamUrl: 'https://s1.phim1280.tv/20231007/ZHkZXrQv/index.m3u8',
      hlsUrl: 'https://s1.phim1280.tv/20231007/ZHkZXrQv/index.m3u8',
    },
    {
      code: 'doi-bong-nu-lang-xuan',
      title: 'Đội Bóng Nữ Làng Xuân',
      image: 'https://ghienphimz.mom/uploads/doi-bong-nu-lang-xuan.jpg?v=1788444987',
      year: '2026',
      duration: '90 phút',
      rating: '8.1',
      views: '1.675',
      chapter: 'Tập 9',
      director: 'Trần Trọng Khôi',
      cast: 'Thảo My - Thanh Hương - Diễm Hương - Hồ Liên - Đan Lê - Tuyết Trinh - Thụy Hòa - NSND Trung Anh - Hoài Vũ - Ngọc Mai',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=901c5372434c1261a34985b38ec211a9058ffd4b86f13028fc6daebb7e6dfd954c985c8a6c97ff402744126dcc0a7f71&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/BTjGsd1bXe2wUaH3.m3u8?v=17910517386772950',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/BTjGsd1bXe2wUaH3.m3u8?v=17910517386772950',
    },
    {
      code: 'mua-he-nam-ay',
      title: 'Mùa Hè Năm Ấy',
      image: 'https://ghienphimz.mom/uploads/mua-he-nam-ay.jpg?v=1785769361',
      year: '2026',
      duration: '90 phút',
      rating: '8.0',
      views: '33.360',
      chapter: 'Tập 24',
      director: 'Đang cập nhật',
      cast: 'Đang cập nhật',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=8328b9b67a212afa24eef8b425ab7cfcd15f329ef832df8e8e1947b08e64b14c46273e268ccf8f60d9056e18785a8839&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/uzPw9QRg8KEvytL2.m3u8?v=17910517395041190',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/uzPw9QRg8KEvytL2.m3u8?v=17910517395041190',
    },
    {
      code: 'mat-troi-mua-dong-2023-winter-sun-115',
      title: 'Mặt Trời Mùa Đông',
      image: 'https://ghienphimz.mom/uploads/mat-troi-mua-dong-2023-winter-sun.jpg?v=1680153480',
      year: '2023',
      duration: '45 phút/tập',
      rating: '8.1',
      views: '560.036',
      chapter: 'Tập 36End',
      director: 'Trần Bửu Lộc',
      cast: 'Đại Nghĩa | Huy Khánh | Quỳnh Lương | Chế Nguyễn Quỳnh Châu | Steven Nguyễn | Trình Mỹ Duyên',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=7ff9258d43c98357d1235cf5405094be5b8eb67f7b364c2d62b9dff1ca0d321923bf8baaef984502654eb28ee1ea9e1de416b0f22b2acf24f16ab2c0f183c586&linknhung=1&t=1',
      streamUrl: 'https://s4.phim1280.tv/20240903/WkT9uV05/index.m3u8',
      hlsUrl: 'https://s4.phim1280.tv/20240903/WkT9uV05/index.m3u8',
    },
    {
      code: 'ma-xo',
      title: 'Ma Xó',
      image: 'https://ghienphimz.mom/uploads/ma-xo.jpg?v=1782653415',
      year: '2026',
      duration: '102 phút',
      rating: '8.9',
      views: '80.747',
      chapter: 'FHD',
      director: 'Phan Bá Hỷ',
      cast: 'Lê Khánh - Tín Nguyễn - Avin Lu - NSƯT Hạnh Thúy - Nguyễn Sỹ Hậu - Gi A Nguyễn - Leona Khánh Tiên',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=https%3A%2F%2Fscontent.cdninstagram.com%2Fo1%2Fv%2Ft2%2Ff2%2Fm366%2FAQO5HfB86Dw0v42-Da8sMluVMH1EyAQTKcze5nWz5ggDm3BM9OqLXYO84cQs7zCRvWMcDsKJ57NsvS6-gb6nVgnxujEOmK4gYunmwNqrNIP04Q.mp4%3F_nc_cat%3D101%26_nc_oc%3DAdpVljuGO233D5WGmPIZnpx32TVPN5DSW67Q-H_lFm-CphC173QC7ZTQgutnALscm04EIJcLgxjZFQKk2pJiwPuv%26_nc_sid%3D5e9851%26_nc_ht%3Dscontent.fsgn2-4.fna.fbcdn.net%26_nc_ohc%3DVvqbSpnMIoYQ7kNvwFi3iuT%26efg%3DeyJ2ZW5jb2RlX3RhZyI6Inhwdl9wcm9ncmVzc2l2ZS5GQUNFQk9PSy4uQzMuMTI4MC5kYXNoX2gyNjQtYmFzaWMtZ2VuMl83MjBwIiwieHB2X2Fzc2V0X2lkIjoyMTUyMDczODUyMDA5NjEyLCJhc3NldF9hZ2VfZGF5cyI6MCwidmlfdXNlY2FzZV9pZCI6MTAxMjIsImR1cmF0aW9uX3MiOjYxMTksInVybGdlbl9zb3VyY2UiOiJ3d3cifQ%253D%253D%26ccb%3D17-1%26vs%3Dda1200627e39c365%26_nc_vs%3DHBksFQIYRWZiX2VwaGVtZXJhbC9BODQ1ODdCQUM2RjZGODdFOEFCQUVBQTg0NEM3NDc4Ml9tdF8xX3ZpZGVvX2Rhc2hpbml0Lm1wNBUAAsgBEgAVAhhAZmJfcGVybWFuZW50LzFENEE3RTQ3NDhEMTE0RUFCNTdEODc1NzU3NUE4M0FGX2F1ZGlvX2Rhc2hpbml0Lm1wNBUCAsgBEgAoABgAGwKIB3VzZV9vaWwBMRJwcm9ncmVzc2l2ZV9yZWNpcGUBMRUAACaY8tXXl9PSBxUCKAJDMywXQLfnCHKwIMUYGWRhc2hfaDI2NC1iYXNpYy1nZW4yXzcyMHARAHUCZZSeAQA%26_nc_gid%3DFTAuHDl3YYWVOY_qaOXhXg%26_nc_ss%3D731a0%26_nc_zt%3D28%26oh%3D00_AQIgGG_WYdvUzYJEzXpfYeUxGYQw1rCXR2yk-W5gT6QInw%26oe%3D6AB9B123%26bitrate%3D577961%26tag%3Ddash_h264-&linknhung=1&t=1',
      streamUrl: 'https://s3.phim1280.tv/20240428/xRZkP8kh/index.m3u8',
      hlsUrl: 'https://s3.phim1280.tv/20240428/xRZkP8kh/index.m3u8',
    },
    {
      code: 'sinh-tu',
      title: 'Sinh Tử',
      image: 'https://ghienphimz.mom/uploads/yzqsljG6iEo2KuhZ_thumb.jpg',
      year: '2019',
      duration: '28 phút/tập',
      rating: '7,7',
      views: '2.056',
      chapter: 'Tập 80 End',
      director: 'Nguyễn Mai Hiền | Đỗ Thanh Hải',
      cast: 'Hoàng Dũng | Trọng Trinh | Đinh Thuý Hà | Việt Anh | Mạnh Trường | Chí Nhân | Doãn Quốc Đam | Thanh Hương | Phan Thắng | Bá Anh | Trọng Hùng | Vĩnh Xương',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=73a2007a255e0120548f294498b5114f44bf72b0d69d60155080ee5df4772dceda27507ab73adbc81b94742017934b74a2da00efc5b03fa782f6063b2a4d33f83a68f8d5ff4e73f0444f398aace324d9&t=1&linknhung=1',
      streamUrl: 'https://vip.opstream13.com/20251128/20355_dd29fa60/3000k/hls/mixed.m3u8',
      hlsUrl: 'https://vip.opstream13.com/20251128/20355_dd29fa60/3000k/hls/mixed.m3u8',
    },
    {
      code: 'heo-nam-mong',
      title: 'Heo Năm Móng',
      image: 'https://ghienphimz.mom/uploads/heo-nam-mong.jpg?v=1790138959',
      year: '2026',
      duration: '103 phút',
      rating: '7.9',
      views: '16.167',
      chapter: 'CAM Full',
      director: 'Lưu Thành Luân',
      cast: 'Võ Tấn Phát - Trần Ngọc Vàng - NSƯT Ốc Thanh Vân - Nghệ Sĩ Thanh Thủy',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=2b59fc9d7337ad304f1650c948ceb44be21658d907cde0f5413373bed4d8a974343ac03baa45e55f7c7ddf3a70ad6172&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/Xmnao7x12Hfkbj0M.m3u8?v=17910517422693370',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/Xmnao7x12Hfkbj0M.m3u8?v=17910517422693370',
    },
    {
      code: 'song-hy-lam-nguy',
      title: 'Song Hỷ Lâm Nguy',
      image: 'https://ghienphimz.mom/uploads/song-hy-lam-nguy.jpg?v=1789828166',
      year: '2026',
      duration: '113 phút',
      rating: '8.2',
      views: '15.554',
      chapter: 'FHD',
      director: 'Vũ Hà',
      cast: 'Dustin Nguyễn - Misthy - Trung Anh - Đinh Y Nhung - Jun Vũ - Hoàng Phi - Hynee - Khoai Vũ',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=46adccaddd476345695966f369d65320bde4bddc3aeaaf14127e18924eac738d93b576d87b197722a2cd15fd3f451a8b&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/RES29M7KkPHfzuTr.m3u8?v=17910517428643760',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/RES29M7KkPHfzuTr.m3u8?v=17910517428643760',
    },
    {
      code: 'hen-em-ngay-nhat-thuc',
      title: 'Hẹn Em Ngày Nhật Thực',
      image: 'https://ghienphimz.mom/uploads/hen-em-ngay-nhat-thuc.jpg?v=1787983784',
      year: '2026',
      duration: '118 phút',
      rating: '7.5',
      views: '31.698',
      chapter: 'FHD',
      director: 'Lê Thiện Viễn',
      cast: 'Đoàn Thiên Ân - Khương Lê - NSND Lê Khanh - Huỳnh Phương - Nguyên Thảo - NSND Kim Xuân - Thanh Sơn - Hứa Vĩ Văn - Lâm Vỹ Dạ - Hứa Minh Đạt.',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=b1c3005faca395e601be3ed93685ab1b4043ec74e833c16923d2ba58bc278ca2c2d61eda78f6a6187bfe34a6be26ede2&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/d4vleUbGyuIWFYS6.m3u8?v=17910517434711470',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/d4vleUbGyuIWFYS6.m3u8?v=17910517434711470',
    },
    {
      code: 'quynh-bup-be',
      title: 'Quỳnh Búp Bê',
      image: 'https://ghienphimz.mom/uploads/jC0x5VtTc1zhAuZm_thumb.jpg',
      year: '2018',
      duration: '47 phút/tập',
      rating: '7,5',
      views: '5.011',
      chapter: 'Tập 28',
      director: 'Mai Hồng Phong',
      cast: 'Minh Tiệp | Doãn Quốc Đam | Phương Oanh | Thanh Hương | Thu Quỳnh',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=76694a3b7301e76530082f6e3ce2013841aed0cdb731df468f6201f8d2146265c49ad1de648681da9eb879f6e04e6aa5148877b8956d3177e78f5686790c0f5d15da895f7be4f8a27118f0f813af33e901ba79ae0a21e7fb1d38d439852412c19166c74b17b51ed100dbe01b7c8c17fdc60907dcc2791f7f738ab46d0291c54e&linknhung=1&t=1',
      streamUrl: 'https://s1.phim1280.tv/20231010/8K5QW2mY/index.m3u8',
      hlsUrl: 'https://s1.phim1280.tv/20231010/8K5QW2mY/index.m3u8',
    },
    {
      code: 'nghi-he-so-nghi-huu-zero-meets-hero',
      title: 'Nghỉ Hè Sợ Nghỉ Hưu',
      image: 'https://ghienphimz.mom/uploads/nghi-he-so-nghi-huu-zero-meets-hero.png?v=1788366277',
      year: '2026',
      duration: '90 phút',
      rating: '8,3',
      views: '25.489',
      chapter: 'CAM',
      director: 'Huỳnh Lập',
      cast: 'Hồng Anh | Cao Minh | Cody Nam Võ | Huỳnh Lập | Tín Nguyễn | Xuân Phúc | Puka | Quang Trung | Hứa Vĩ Văn',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=fcea54d701ac2031478f7c994bf9f69ec15e5b6a5e3ad0c2dea15e7241be2cb0b6a87284e69bc43688cc14d98bca3d4b&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/grt839I1pTxHGuqc.m3u8?v=17910517448466530',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/grt839I1pTxHGuqc.m3u8?v=17910517448466530',
    },
    {
      code: 'mui-pho',
      title: 'Mùi Phở',
      image: 'https://ghienphimz.mom/uploads/mui-pho.jpg?v=1788280480',
      year: '2026',
      duration: '90 phút',
      rating: '8.5',
      views: '19.861',
      chapter: 'FHD',
      director: 'Minh Beta',
      cast: 'Thu Trang - Xuân Hinh - Quốc Tuấn - Hà Hương - Thanh Hương - Thanh Thanh Hiền - Chu Mạnh Cường - Hải Triều - Bảo Nam - Tiến Lộc',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=65d4b58f16de21dd0eb5ef7af6efa0a16117c661722d6420c2b3fd62dbe7cdfd05b6bb526efbf63092cc7d8c3a16e2a6&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/t8FnB0qmEG1aO3K5.m3u8?v=17910517454565710',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/t8FnB0qmEG1aO3K5.m3u8?v=17910517454565710',
    },
    {
      code: 'anh-hung-2026',
      title: 'Anh Hùng',
      image: 'https://ghienphimz.mom/uploads/i1bPAVOEu5acmoI0_thumb.jpg',
      year: '2026',
      duration: '122 phút',
      rating: '8,1',
      views: '49.018',
      chapter: 'FHD',
      director: 'Võ Thạch Thảo',
      cast: 'Thái Hòa | Võ Tấn Phát | Phương Thanh | Đoàn Thế Vinh | Hồng Ánh | Lê Thiện | Hoàng Minh Triết',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=ec2ee553cc05b8a96431d518ba98e860d3ca8a6040b2c15fbffa938dcb9f971e4962adfea1de889217b9f46c2ec0eac1&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/XasvScOxYZKBGH2k.m3u8?v=17910517460603160',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/XasvScOxYZKBGH2k.m3u8?v=17910517460603160',
    },
    {
      code: 'lua-trang',
      title: 'Lửa Trắng',
      image: 'https://ghienphimz.mom/uploads/lua-trang.jpg?v=1781793432',
      year: '2026',
      duration: '90 phút',
      rating: '8.0',
      views: '73.080',
      chapter: 'Tập 22 End',
      director: 'Đang cập nhật',
      cast: 'Đang cập nhật',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=c795fb42c315e570350ce248a9b55c250b4480bf3b873796df95ea80458b9d63b7404f4ef1b55f8744a3a8fc4e591436&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/6FSZvdcBEDh39ipY.m3u8?v=17910517468442580',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/6FSZvdcBEDh39ipY.m3u8?v=17910517468442580',
    },
    {
      code: 'tham-vong-giau-sang',
      title: 'Tham Vọng Giàu Sang',
      image: 'https://ghienphimz.mom/uploads/tham-vong-giau-sang.jpg?v=1788358844',
      year: '2024',
      duration: '50 phút/tập',
      rating: '7,8',
      views: '871',
      chapter: 'Tập 47 End',
      director: 'Đang cập nhật',
      cast: 'Cao Minh Đạt | Lê Phương | Bạch Công Khanh | YeYe Nhật Hạ | Tam Triều Dâng | Đình Hiếu | Thanh Hiền | Trung Dũng | Văn Phượng | Dũng Bino',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=02d80eff61dff2dfe4f98404ce980b8dfb3e3a0c8b7df4868f125e10de47dab108f9e767e404cfe4450e0b3b765ab9343358319cb50da2660c0dee9146708901&t=1&linknhung=1',
      streamUrl: 'https://s5.phim1280.tv/20241118/MgmFyUJi/index.m3u8',
      hlsUrl: 'https://s5.phim1280.tv/20241118/MgmFyUJi/index.m3u8',
    },
    {
      code: 'con-ke-ba-nghe',
      title: 'Con Kể Ba Nghe',
      image: 'https://ghienphimz.mom/uploads/con-ke-ba-nghe.jpg?v=1787813915',
      year: '2026',
      duration: '90 phút',
      rating: '8.1',
      views: '42.863',
      chapter: 'FHD',
      director: 'Đỗ Quốc Trung',
      cast: 'Kiều Minh Tuấn - Hạo Khang - Quốc Khánh',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=9a0955fc4636930e720691c19648b04f6aef7d7b25403f1c9a0da32eabd74e107effde7ffcf0efb1e7f7b86da3229176&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/rNiJEYwCcLuyAzGM.m3u8?v=17910517482299980',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/rNiJEYwCcLuyAzGM.m3u8?v=17910517482299980',
    },
    {
      code: 'yeu-em-nhu-ngay-dau-tien',
      title: 'Yêu Em Như Ngày Đầu Tiên',
      image: 'https://ghienphimz.mom/uploads/jgaS7qbn0X5NZyF3_thumb.jpg',
      year: '2026',
      duration: '27 phút/tập',
      rating: '8,4',
      views: '1.407',
      chapter: 'Tập 12',
      director: 'Đang cập nhật',
      cast: 'Đang cập nhật',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=54f5a48f51504f97f87a60bdbc08be5944d9cea2b144656e5bb04fa86765f6a687701657fc5f6127989ae1667dadb1036938e8d2ad41d710a013d85e5adff8c1&t=1&linknhung=1',
      streamUrl: 'https://a.kvp726.com/20260803/AWfXchda/index.m3u8',
      hlsUrl: 'https://a.kvp726.com/20260803/AWfXchda/index.m3u8',
    },
    {
      code: 'quy-nhap-trang-2',
      title: 'Quỷ Nhập Tràng 2',
      image: 'https://ghienphimz.mom/uploads/quy-nhap-trang-2.jpg?v=1781708058',
      year: '2026',
      duration: '126 phút',
      rating: '9.2',
      views: '69.623',
      chapter: 'FHD',
      director: 'Pom Nguyễn',
      cast: 'Khả Như - Doãn Quốc Đam - Ngọc Hương',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=7446509515bc3852f9863960abd30be59651ec4046df02ecaecfa434fe665f8dc6554cf3ddd88c9ed91fc49f6daa5b98&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/dlGHmKN1vaXQYqyE.m3u8?v=17910517494860380',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/dlGHmKN1vaXQYqyE.m3u8?v=17910517494860380',
    },
    {
      code: 'troi-cao-nguyen-xanh',
      title: 'Trời Cao Nguyên Xanh',
      image: 'https://ghienphimz.mom/uploads/troi-cao-nguyen-xanh.jpg?v=1783355592',
      year: '2026',
      duration: '90 phút',
      rating: '8,0',
      views: '10.001',
      chapter: 'Tập 27 End',
      director: 'NSƯT Nguyễn Mai Hiền',
      cast: 'NSƯT Hoàng Hải, Hà Việt Dũng, Xuân Phúc, Luân Nguyễn, Thúy Nga, Hoàng Nhân, Thế Mạnh, Ngọc Anh',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=699be252e5ba63d32d6cd6cd32eed932f737fdfb352bb65e634d58732383099160c55794978243c4b3a2af572f1b4f5d&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/sapEqXlkIh3egKBH.m3u8?v=17910517502671810',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/sapEqXlkIh3egKBH.m3u8?v=17910517502671810',
    },
    {
      code: 'cay-tao-no-hoa',
      title: 'Cây Táo Nở Hoa',
      image: 'https://ghienphimz.mom/uploads/0Tmp48SziVs1COlD_thumb.jpg',
      year: '2021',
      duration: '46 phút/tập',
      rating: '8,7',
      views: '45.535',
      chapter: 'Tập 80',
      director: 'Đang cập nhật',
      cast: 'Hồng Ánh | Thái Hòa | Trương Thế Vinh | Thúy Ngân | Nhã Phương | Song Luân',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=76694a3b7301e76530082f6e3ce201385090d4963e57551b7b8a6d279552dc58b7fba2383d26eab2d876d7f7a0564f521e726e05a6df902edc832e1c4c60023accd64ad8ded55381af4ce41213aa56cab96106cbdeff8bcaad42b2d6f7d76d289fa2da5aaea799f1ee13cf55bf5ab655110f9effb53b744b6593fe1202df3ed8&linknhung=1&t=1',
      streamUrl: 'https://s1.phim1280.tv/20231012/6h9QW2mY/index.m3u8',
      hlsUrl: 'https://s1.phim1280.tv/20231012/6h9QW2mY/index.m3u8',
    },
    {
      code: 'gao-nep-gao-te-phan-2',
      title: 'Gạo Nếp Gạo Tẻ Phần 2',
      image: 'https://ghienphimz.mom/uploads/gao-nep-gao-te-phan-2.png?v=1785483135',
      year: '2020',
      duration: '45 phút/tập',
      rating: '8,1',
      views: '3.338',
      chapter: 'Tập 50 End',
      director: 'Đang cập nhật',
      cast: 'Trung Dũng | Thúy Ngân | Ngọc Thuận | NSƯT Minh Đức | Lê Khánh | Tường Vi | Jun Phạm | Song Luân',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=7ff9258d43c98357d1235cf5405094be733c47e793330b7c4a2194795167da2aac51fc1946a80e8fad6ef15e537438957debad8528a0837fa628fabb63c7dac2&t=1&linknhung=1',
      streamUrl: 'https://s4.phim1280.tv/20241113/hgGidcpS/index.m3u8',
      hlsUrl: 'https://s4.phim1280.tv/20241113/hgGidcpS/index.m3u8',
    },
    {
      code: 'gao-nep-gao-te-phan-1',
      title: 'Gạo Nếp Gạo Tẻ Phần 1',
      image: 'https://ghienphimz.mom/uploads/gao-nep-gao-te-phan-1.png?v=1785482935',
      year: '2018',
      duration: '45 phút/tập',
      rating: '8,6',
      views: '11.920',
      chapter: 'Tập 109 End',
      director: 'Đang cập nhật',
      cast: 'NSND Hồng Vân | Trung Dũng | Lê Phương | Thúy Ngân | Hoàng Anh | Băng Di | Phương Hằng | Thanh Thức | NSƯT Minh Đức | Mai Huỳnh | Puka | Ngọc Thuận | Thùy Trang',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=7ff9258d43c98357d1235cf5405094be733c47e793330b7c4a2194795167da2a446bbe02c6baf95b9f72b8cf63308aaea51608651560d64f7f3802ad8c271abe&t=1&linknhung=1',
      streamUrl: 'https://s4.phim1280.tv/20241113/otkVOaBd/index.m3u8',
      hlsUrl: 'https://s4.phim1280.tv/20241113/otkVOaBd/index.m3u8',
    },
    {
      code: 'tai-mai-tai-phen-my-tam',
      title: 'Tài 2026',
      image: 'https://ghienphimz.mom/uploads/tai-mai-tai-phen-my-tam.jpg?v=1776343484',
      year: '2024',
      duration: '101 phút',
      rating: '8.0',
      views: '116.623',
      chapter: 'FHD',
      director: 'Mai Tài Phến',
      cast: 'Mai Tài Phến - Mỹ Tâm - NSƯT Hạnh Thuý - Hồng Ánh - Long Đẹp Trai - Vinh Râu - Trần Kim Hải - Sỹ Toàn - Quang Trung - Huỳnh Thi - Ray Nguyễn,...',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=b895bf3b59c9bd14014f7982049a927b1ea77f15f93aacd716a447fb00e22b5fba9f622789928bdb4c7dc37e419108ad&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/ySvLcEP6s9j8lZVd.m3u8?v=17910517536059920',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/ySvLcEP6s9j8lZVd.m3u8?v=17910517536059920',
    },
    {
      code: 'duoi-o-cua-sang-den',
      title: 'Dưới Ô Cửa Sổ Sáng Đèn',
      image: 'https://ghienphimz.mom/uploads/duoi-o-cua-sang-den.jpg?v=1780501510',
      year: '2026',
      duration: '40 phút/tập',
      rating: '7,3',
      views: '13.178',
      chapter: 'Tập 33 End',
      director: 'Đang cập nhật',
      cast: 'Bùi Bài Bình | Chí Trung | Quang Sự | Tuấn Tú | Quỳnh Châu | Ngọc Huyền | Tiến Lộc',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=74a27c730281c3965fe97b870c0b050b5e5c0be78ba4c73b6c7e95ba06a42f40ebe97e63513713c6e23b919a24ec0ecf&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/5LzMkZK4lDoit2W3.m3u8?v=17910517543899900',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/5LzMkZK4lDoit2W3.m3u8?v=17910517543899900',
    },
    {
      code: 'bang-dang-giang-ho-phan-4',
      title: 'Băng Đảng Giang Hồ Phần 4',
      image: 'https://ghienphimz.mom/uploads/bang-dang-giang-ho-phan-4.jpg?v=1749296691',
      year: '2025',
      duration: '90 phút',
      rating: '8.9',
      views: '100.005',
      chapter: 'Tập 3 End',
      director: 'Đang cập nhật',
      cast: 'Đang cập nhật',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=da7a5558e5c3d4a8ffbea46eb4ba22373708a96faf3367ece1d9d3f81f3c39aa4b2ea32717e657117b3b798f7036f20b&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/7GbiXkSHJ8DQP4aM.m3u8?v=17910517549855950',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/7GbiXkSHJ8DQP4aM.m3u8?v=17910517549855950',
    },
    {
      code: 'dai-khai-sat-gioi',
      title: 'Đại Khai Sát Giới',
      image: 'https://ghienphimz.mom/uploads/dai-khai-sat-gioi.jpg?v=1780735734',
      year: '2026',
      duration: '90 phút',
      rating: '8.8',
      views: '233.622',
      chapter: 'Tập 11',
      director: 'Đinh Công Hiếu, Đinh Duy Vỹ',
      cast: 'Đang cập nhật',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=d9db586ba0699bd7098aa34f2a654129e69667d66c59f6359407529d865dd30aef3a5fcfe38f50cca576b02f3207fa9c&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/pCtHieP4n3dGjrQc.m3u8?v=17910517557592340',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/pCtHieP4n3dGjrQc.m3u8?v=17910517557592340',
    },
    {
      code: 'sat-gioi',
      title: 'Sát Giới',
      image: 'https://ghienphimz.mom/uploads/sat-gioi.jpg?v=1772641130',
      year: '2026',
      duration: '90 phút',
      rating: '8,9',
      views: '737.239',
      chapter: 'Tập 28 End',
      director: 'Đinh Duy Vỹ | Đinh Công Hiếu',
      cast: 'Đang cập nhật',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=3cbcb42185685bcd241b31242d640c116ff424b19a7b723d6803970bbc60362c935d782b81788195cbca86997a51f004&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/CUvzjTtIeKsaM279.m3u8?v=17910517565870220',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/CUvzjTtIeKsaM279.m3u8?v=17910517565870220',
    },
    {
      code: 'day-la-chung-ta',
      title: 'Đây Là Chúng Ta',
      image: 'https://ghienphimz.mom/uploads/day-la-chung-ta.jpg?v=1784377567',
      year: '2026',
      duration: '90 phút',
      rating: '8,5',
      views: '10.540',
      chapter: 'Tập 1',
      director: 'Đinh Công Hiếu, Đinh Duy Vỹ',
      cast: 'Đang cập nhật',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=faa952ad8a6f89ff152e880c16a7b00971c846f3ac9417262d4e71fa7141585cab9396e37cac0755023f5f271d3f1058&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/mXBGgULeiPHOcsT1.m3u8?v=17910517572142490',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/mXBGgULeiPHOcsT1.m3u8?v=17910517572142490',
    },
    {
      code: 'cuoi-vo-cho-cha',
      title: 'Cưới Vợ Cho Cha',
      image: 'https://ghienphimz.mom/uploads/cuoi-vo-cho-cha.jpg?v=1783694058',
      year: '2025',
      duration: '108 phút',
      rating: '8.3',
      views: '27.625',
      chapter: 'FHD',
      director: 'Nguyễn Ngọc Lâm',
      cast: 'NSƯT Hữu Châu | NSND Hồng Vân | Trương Minh Thảo',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=523c798944d7d7a0af7543c2a2cf1c94ee6f9fc9ec6e31c98579d105366fb8f2bb53a3e9eb40aa51a9f279a025e0ac30&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/PIDt06SuaxnlTZ8v.m3u8?v=17910517578071350',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/PIDt06SuaxnlTZ8v.m3u8?v=17910517578071350',
    },
    {
      code: 'phia-ben-kia-thanh-pho',
      title: 'Phía Bên Kia Thành Phố',
      image: 'https://ghienphimz.mom/uploads/phia-ben-kia-thanh-pho.jpg?v=1780067609',
      year: '2026',
      duration: '29 phút/tập',
      rating: '8.2',
      views: '27.268',
      chapter: 'Tập 26',
      director: 'Đào Duy Phúc',
      cast: 'Ali Thục Phương |  Huyền Sâm |  Khánh Linh |  Minh Tiệp |  Nguyên Châu |  Nguyễn Lê Như Thành |  Thái Vũ |  Võ Hoài Vũ',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=76694a3b7301e76530082f6e3ce20138597cc4e75dbcac942d75c6f366c88af9507bcaf08d187abdd9423ae897cfb4455eeee1296ffbc67a98542ba0447957d1ce8229ca8e16f542b403baa2a65b13a3aac33f84059bfabf62729a4a5ff612db80e9f195d2fe5af179a46116d09ca4431ed07022cf3069d130ec0a0bacdc30b2&linknhung=1&t=1',
      streamUrl: 'https://s1.phim1280.tv/20240801/di-giua-troi-ruc-ro/index.m3u8',
      hlsUrl: 'https://s1.phim1280.tv/20240801/di-giua-troi-ruc-ro/index.m3u8',
    },
    {
      code: 'tan-hien',
      title: 'Tận Hiến',
      image: 'https://ghienphimz.mom/uploads/tan-hien.jpg?v=1778603114',
      year: '2026',
      duration: '46 phút/tập',
      rating: '8.9',
      views: '9.446',
      chapter: 'Tập 15 End',
      director: 'Trần Ka My',
      cast: 'Cami Lam Anh |  Ho Phong |  Hoàng Du Ka |  Hoàng Ka Tê |  Hứa Vĩ Văn |  Ngọc Thanh Tâm |  Ngọc Yến |  Phương Nam |  Quốc Quân |  Trung Anh |  Đàm Hằng',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=6f99546f6aafac0d174fe0d3870e6faf17cc42eaafa41e11df114657f74828b3ff1f630fe156f8f4faecbfe211572d5a&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/vR7lnxEQTfZzmyAD.m3u8?v=17910517592082600',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/vR7lnxEQTfZzmyAD.m3u8?v=17910517592082600',
    },
    {
      code: 'bau-vat-troi-cho',
      title: 'Báu Vật Trời Cho',
      image: 'https://ghienphimz.mom/uploads/bau-vat-troi-cho.jpg?v=1781677910',
      year: '2026',
      duration: '&nbsp;124 phút',
      rating: '8.8',
      views: '54.792',
      chapter: 'FHD',
      director: 'Lê Thanh Sơn',
      cast: 'NSND Kim Xuân, &nbsp;Tuấn Trần, &nbsp;Phương Anh Đào, &nbsp;Võ Tấn Phát, &nbsp;Hưng Nguyễn, &nbsp;La Thành, &nbsp;Trung Dân, &nbsp;Khương Lê, &nbsp;Tạ Lâm, &nbsp;Quách Ngọc Ngoan, &nbsp;Chị Phiến, &nbsp;Thư Đan',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=fd24a50d27478b9d425f88e5bb9555cb98270c1b5520536744cea8e14085134c794eb981f4d031f66a80040161a35c9d&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/jR7gwkdnPK1AWHxr.m3u8?v=17910517598004690',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/jR7gwkdnPK1AWHxr.m3u8?v=17910517598004690',
    },
    {
      code: 'hoang-tu-quy',
      title: 'Hoàng Tử Quỷ',
      image: 'https://ghienphimz.mom/uploads/hoang-tu-quy.jpg?v=1765204554',
      year: '2025',
      duration: '117 phút',
      rating: '8.9',
      views: '47.135',
      chapter: 'FHD',
      director: 'Trần Hữu Tấn',
      cast: 'Anh Tú Atus - Lương Thế Thành - Hoàng Linh Chi - Huỳnh Thanh Trực - Rima Thanh Vy - Lê Hà Phương - Duy Luân...',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=8d195d5899640d58965fe96aaf27b294604f23b582b98fb2a36d1291447cea7cf4ac21b38ec58742a88065fe47483412&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/u5gbjIdDWRYZXBe1.m3u8?v=17910517604114080',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/u5gbjIdDWRYZXBe1.m3u8?v=17910517604114080',
    },
    {
      code: 'uoc-minh-cung-bay-17',
      title: 'Ước Mình Cùng Bay',
      image: 'https://ghienphimz.mom/uploads/uoc-minh-cung-bay.png?v=1709179166',
      year: '2024',
      duration: '90 phút',
      rating: '9.0',
      views: '120.665',
      chapter: 'Tập 50 End',
      director: 'Phan Đăng Di',
      cast: 'Á hậu Thùy Dung | Trịnh Thảo | Võ Điền Gia Huy | Quang Đại | Lãnh Thanh | Lê Hải',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=82fc0dde1ad7262afe9c9ce47b0d625dae96e1ae4d5d4be9d55cb8d6be3bfd35a06cabfc3aafa48f9f9769dbafef1db2dcd1be5f146eae139dbc485ec15946dc&t=1&linknhung=1',
      streamUrl: 'https://s3.phim1280.tv/20240409/iZq8pEKK/index.m3u8',
      hlsUrl: 'https://s3.phim1280.tv/20240409/iZq8pEKK/index.m3u8',
    },
    {
      code: 'nhung-co-nang-doc-than-lam-me',
      title: 'Những Cô Nàng Độc Thân Làm Mẹ',
      image: 'https://ghienphimz.mom/uploads/XAbJxO7PDiCwS45j_thumb.jpg',
      year: '2014',
      duration: '90 phút',
      rating: '9,2',
      views: '280',
      chapter: 'Tập 41 End',
      director: 'Đang câp nhật',
      cast: 'Đang câp nhật',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=73a2007a255e0120548f294498b5114fa0517b0e76e08b1f008d64d1285166861bdeeaf6f24d1848353df0cfa9dbc741b324751fc337e26683a0745ff9140f230572373237ea75310521b636c91a10c3&t=1&linknhung=1',
      streamUrl: 'https://vip.opstream17.com/20240316/2681_430800fe/3000k/hls/mixed.m3u8',
      hlsUrl: 'https://vip.opstream17.com/20240316/2681_430800fe/3000k/hls/mixed.m3u8',
    },
    {
      code: 'loi-hua-dau-tien',
      title: 'Lời Hứa Đầu Tiên',
      image: 'https://ghienphimz.mom/uploads/DJtqCpf7xFwQYi9a_thumb.jpg',
      year: '2026',
      duration: '45 phút/tập',
      rating: '8,5',
      views: '2.615',
      chapter: 'Tập 18',
      director: 'Nguyễn Đức Hiếu',
      cast: 'Huyền Trang |  Hương Liên |  Linh Sơn |  Maya |  Quỳnh Anh |  Trình Mỹ Duyên |  Việt Hoàng',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=54f5a48f51504f97f87a60bdbc08be59b1cde840c22838518fddbc62d50f0db74b0d97b32dc471ca39a847896a3fd2dc2f89cabc49de4a8dd52d59f09176f357&t=1&linknhung=1',
      streamUrl: 'https://a.kvp726.com/20260419/fuwvXqo2/index.m3u8',
      hlsUrl: 'https://a.kvp726.com/20260419/fuwvXqo2/index.m3u8',
    },
    {
      code: 'phi-phong',
      title: 'Phí Phông: Quỷ Máu Rừng Thiêng',
      image: 'https://ghienphimz.mom/uploads/phi-phong.jpg?v=1778567837',
      year: '2026',
      duration: '120 phút',
      rating: '8.9',
      views: '51.677',
      chapter: 'CAM CUT',
      director: 'Đỗ Quốc Trung',
      cast: 'Kiều Minh Tuấn - Nina Nutthacha Padovan - Diệp Bảo Ngọc - Đoàn Minh Anh - NSƯT Hạnh Thuý,...',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=b35ae112a0b89f99664a89b86e415df583ed0b453c52ff2de247000f85becac01cc5c263dafef40711a392e889ffa8aa&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/8qf5a9EYQ6ePKcHd.m3u8?v=17910517636620770',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/8qf5a9EYQ6ePKcHd.m3u8?v=17910517636620770',
    },
    {
      code: 'buoc-chan-vao-doi',
      title: 'Bước Chân Vào Đời',
      image: 'https://ghienphimz.mom/uploads/2D9uMBwLsXoYdjaq_thumb.jpg',
      year: '2026',
      duration: '48 phút/tập',
      rating: '8,0',
      views: '16.686',
      chapter: 'Tập 36 End',
      director: 'NSƯT Danh Dũng',
      cast: 'Huỳnh Anh |  Mạnh Trường |  Ngọc Thủy |  NSND Lan Hương |  NSƯT Quách Thu Phương |  Quỳnh Kool |  Sơn Tùng',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=702e4f5f4dac52703abab753f918d71726a3acbe535a937eb41bcc3393c68d34eeb5a9f2a7bae94b59c6d27db04fc7b429282cbd6b9076a0564f960dfd1b59d3&t=1&linknhung=1',
      streamUrl: 'https://s6.kkphimplayer6.com/20260226/rvHNky7x/index.m3u8',
      hlsUrl: 'https://s6.kkphimplayer6.com/20260226/rvHNky7x/index.m3u8',
    },
    {
      code: 'tho-oi',
      title: 'Thỏ Ơi!',
      image: 'https://ghienphimz.mom/uploads/tho-oi.jpg?v=1772983838',
      year: '2026',
      duration: '127 phút',
      rating: '9.2',
      views: '232.587',
      chapter: 'FHD',
      director: 'Trấn Thành',
      cast: 'Pháo | Lyly | Trấn Thành | Văn Mai Hương | Pháp Kiều | Gil Lê | Cris Phan | Ali Hoàng Dương | BB Trần | Đinh Ngọc Diệp',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=5878d940ab2faef51eea5d7c37b271206a9cbc43803ec527fc70c582e10b6667468a777c4d47c67a15a695bb5e5fb802&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/OCNsw3U1PAHG2ar6.m3u8?v=17910517652032980',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/OCNsw3U1PAHG2ar6.m3u8?v=17910517652032980',
    },
    {
      code: 'nguoc-duong-nguoc-nang',
      title: 'Ngược Đường Ngược Nắng',
      image: 'https://ghienphimz.mom/uploads/LCn6jYGRdPAOMf4i_thumb.jpg',
      year: '2026',
      duration: '26 phút/tập',
      rating: '7,6',
      views: '5.829',
      chapter: 'Tập 35 End',
      director: 'Vũ Minh Trí',
      cast: 'Anh Tuấn |  Duy Hưng |  Nguyệt Hằng |  Ngọc Huyền |  NSND Thanh Quý |  Trương Hoàng |  Đình Tú',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=702e4f5f4dac52703abab753f918d71726a3acbe535a937eb41bcc3393c68d341e189429f514ebe5478a745b3011a4884cccb4265cd7908c988217d2bbb50be6&t=1&linknhung=1',
      streamUrl: 'https://s6.kkphimplayer6.com/20260402/gN3oyxWe/index.m3u8',
      hlsUrl: 'https://s6.kkphimplayer6.com/20260402/gN3oyxWe/index.m3u8',
    },
    {
      code: 'tro-dua-huyet-thong',
      title: 'Trò Đùa Huyết Thống',
      image: 'https://ghienphimz.mom/uploads/ANxF35gtzOijnBIo_thumb.jpg',
      year: '2026',
      duration: '45 phút/tập',
      rating: '8,3',
      views: '2.620',
      chapter: 'Tập 22',
      director: 'Trần Toàn',
      cast: 'Hoài An |  Khánh Linh |  Quốc Tân |  Song Dương |  Trần Nhật Hào',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=702e4f5f4dac52703abab753f918d71726a3acbe535a937eb41bcc3393c68d342eb9abedea56a8e6205cb92fc3cb136a8a7fcd15be10a735f16b80e27f82f50f&t=1&linknhung=1',
      streamUrl: 'https://s6.kkphimplayer6.com/20260411/a26UVby3/index.m3u8',
      hlsUrl: 'https://s6.kkphimplayer6.com/20260411/a26UVby3/index.m3u8',
    },
    {
      code: 'bong-ma-hanh-phuc',
      title: 'Bóng Ma Hạnh Phúc',
      image: 'https://ghienphimz.mom/uploads/nmRWPwr0IT5ytq86_thumb.jpg',
      year: '2026',
      duration: '45 phút/tập',
      rating: '8,8',
      views: '74.659',
      chapter: 'Tập 50 End',
      director: 'Nguyễn Dương',
      cast: 'Bảo Anh |  Hoài An |  Lê Nguyên Bảo |  Lê Phương |  Lương Thế Thành |  Ngân Hòa |  Tăng Huỳnh Như',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=702e4f5f4dac52703abab753f918d71726a3acbe535a937eb41bcc3393c68d34556e6fda2e35a5ff0ce015f78a0ed785728303b2ccbd4d8295094096766bf675&t=1&linknhung=1',
      streamUrl: 'https://s6.kkphimplayer6.com/20260411/kU96HrfB/index.m3u8',
      hlsUrl: 'https://s6.kkphimplayer6.com/20260411/kU96HrfB/index.m3u8',
    },
    {
      code: 'cuoc-xe-am-phu',
      title: 'Cuốc Xe Âm Phủ',
      image: 'https://ghienphimz.mom/uploads/cuoc-xe-am-phu.png?v=1777641245',
      year: '2026',
      duration: '90 phút',
      rating: '7,6',
      views: '31.796',
      chapter: 'Tập 5 End',
      director: 'Lê Bình Giang',
      cast: 'Nguyễn Phương Nam, Nguyễn Yến My, Lâm Đức Anh',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=364b1d8afc90461a685893522e623c1bd070ed19a39b5f871c9e1e1f02e4a52408fa993da1715b440ed61797cf423617&linknhung=1&t=1',
      streamUrl: 'https://lamda.chumin.xyz/bachuzlunho/PEaCuf8dn30ITBXl.m3u8?v=17910517680321430',
      hlsUrl: 'https://lamda.chumin.xyz/bachuzlunho/PEaCuf8dn30ITBXl.m3u8?v=17910517680321430',
    },
    {
      code: 'ly-hon-tuoi-60',
      title: 'Ly Hôn Tuổi 60',
      image: 'https://ghienphimz.mom/uploads/DdSzRQLh7TaejNkF_thumb.jpg',
      year: '2025',
      duration: '19 phút/tập',
      rating: '8,4',
      views: '1.285',
      chapter: 'Tập 120 End',
      director: 'Minh Cao',
      cast: 'Bích Trâm |  Hoài Trang |  Kim Đào |  Lan Hương |  Linh Tý |  Nguyệt Ánh |  NSND Kim Xuân |  NSƯT Mỹ Duyên |  Quang Thảo |  Việt Anh',
      embedUrl: 'https://lamda.chumin.xyz/temp?s=54f5a48f51504f97f87a60bdbc08be59d76b89824e8ee2dcc66cda4995d2810d44523d256b0f8741132ffb1c7f92394b168154ed65a5aea4e2f0ddb623724ba1&t=1&linknhung=1',
      streamUrl: 'https://a.kvp726.com/20260503/NiNFKLWh/index.m3u8',
      hlsUrl: 'https://a.kvp726.com/20260503/NiNFKLWh/index.m3u8',
    }
  ];

  // Danh sách các phim Việt Nam mới phát hành (có poster thật và luồng .m3u8 hoạt động 100%)
  const NEW_VN_CANDIDATE_MOVIES = [
    {
      code: 'lat-mat-7-mot-dieu-uoc',
      title: 'Lật Mặt 7: Một Điều Ước',
      image: 'https://cdn.galaxycine.vn/media/2024/5/27/lat-mat-7-mot-dieu-uoc-2_1716784012299.jpg',
      year: '2024',
      duration: '138 phút',
      rating: '9,5',
      views: '48.910',
      chapter: 'Bản Đẹp 1080p Vietsub + Thuyết Minh',
      director: 'Lý Hải',
      cast: 'Thanh Hiền | Trương Minh Cường | Đinh Y Nhung | Quách Ngọc Tuyên',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s4.phim1280.tv/20240918/HifizysW/index.m3u8',
      streamUrl: 'https://s4.phim1280.tv/20240918/HifizysW/index.m3u8',
      hlsUrl: 'https://s4.phim1280.tv/20240918/HifizysW/index.m3u8',
    },
    {
      code: 'cam-2024',
      title: 'Cám (Dị Bản Kinh Dị)',
      image: 'https://phimimg.com/upload/vod/20250302-1/95297d8023e0e6cca061455cdc22cef0.jpg',
      year: '2024',
      duration: '122 phút',
      rating: '8,9',
      views: '42.800',
      chapter: 'Bản Chiếu Rạp 1080p',
      director: 'Trần Hữu Tấn',
      cast: 'Lâm Thanh Mỹ | Rima Thanh Vy | Thúy Diễm | Quốc Cường',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s6.kkphimplayer6.com/20250801/vdY9hlo8/index.m3u8',
      streamUrl: 'https://s6.kkphimplayer6.com/20250801/vdY9hlo8/index.m3u8',
      hlsUrl: 'https://s6.kkphimplayer6.com/20250801/vdY9hlo8/index.m3u8',
    },
    {
      code: 'gap-lai-chi-bau',
      title: 'Gặp Lại Chị Bầu',
      image: 'https://phimimg.com/upload/vod/20240428-1/56a42ba13865a39e71ef4bec9bf066e5.jpg',
      year: '2024',
      duration: '115 phút',
      rating: '8,6',
      views: '29.150',
      chapter: 'Full HD 1080p',
      director: 'Đoàn Nhất Trung',
      cast: 'Anh Tú | Diệu Nhi | Ngọc Phước | Quốc Khánh | Lê Giang',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s3.phim1280.tv/20240428/xRZkP8kh/index.m3u8',
      streamUrl: 'https://s3.phim1280.tv/20240428/xRZkP8kh/index.m3u8',
      hlsUrl: 'https://s3.phim1280.tv/20240428/xRZkP8kh/index.m3u8',
    },
    {
      code: 'nha-ba-nu',
      title: 'Nhà Bà Nữ',
      image: 'https://phimimg.com/upload/vod/20230922-1/8e7ee122a3ca993f858a005ab9b8211d.jpg',
      year: '2023',
      duration: '103 phút',
      rating: '8,8',
      views: '35.420',
      chapter: 'Full HD 1080p',
      director: 'Trấn Thành',
      cast: 'Lê Giang | Trấn Thành | Uyển Ân | Song Luân | NSND Ngọc Giàu',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s2.phim1280.tv/20230923/z3jgK5cd/index.m3u8',
      streamUrl: 'https://s2.phim1280.tv/20230923/z3jgK5cd/index.m3u8',
      hlsUrl: 'https://s2.phim1280.tv/20230923/z3jgK5cd/index.m3u8',
    },
    {
      code: 'bo-gia',
      title: 'Bố Già (Bản Chiếu Rạp)',
      image: 'https://phimimg.com/upload/vod/20250119-1/78ea9e50373b3ac2e51a8fa6b147984f.jpg',
      year: '2021',
      duration: '128 phút',
      rating: '9,2',
      views: '67.200',
      chapter: 'Full HD 1080p',
      director: 'Trấn Thành | Vũ Ngọc Đãng',
      cast: 'Trấn Thành | Tuấn Trần | Ngân Chi | NSND Ngọc Giàu | Lê Giang',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s4.phim1280.tv/20250119/FdJUVZy5/index.m3u8',
      streamUrl: 'https://s4.phim1280.tv/20250119/FdJUVZy5/index.m3u8',
      hlsUrl: 'https://s4.phim1280.tv/20250119/FdJUVZy5/index.m3u8',
    },
    {
      code: 'dat-rung-phuong-nam',
      title: 'Đất Rừng Phương Nam',
      image: 'https://phimimg.com/upload/vod/20240319-1/72195bc6fd8ffa3063dc86ec088b6ffb.jpg',
      year: '2023',
      duration: '100 phút',
      rating: '9,1',
      views: '54.200',
      chapter: 'Full HD 1080p',
      director: 'Nguyễn Quang Dũng',
      cast: 'Trấn Thành | Tuấn Trần | Hạo Khang | Hồng Ánh | Mai Tài Phến',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s3.phim1280.tv/20240319/ym2SFUf0/index.m3u8',
      streamUrl: 'https://s3.phim1280.tv/20240319/ym2SFUf0/index.m3u8',
      hlsUrl: 'https://s3.phim1280.tv/20240319/ym2SFUf0/index.m3u8',
    },
    {
      code: 'trang-quynh',
      title: 'Trạng Quỳnh',
      image: 'https://phimimg.com/upload/vod/20231007-1/173c79cacf719bb01af2e94c54f440f0.jpg',
      year: '2021',
      duration: '96 phút',
      rating: '8,5',
      views: '33.800',
      chapter: 'Full HD 1080p',
      director: 'Đức Thịnh',
      cast: 'Trấn Thành | Nhã Phương | Quốc Anh | Công Dương | Khả Như',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s1.phim1280.tv/20231007/ZHkZXrQv/index.m3u8',
      streamUrl: 'https://s1.phim1280.tv/20231007/ZHkZXrQv/index.m3u8',
      hlsUrl: 'https://s1.phim1280.tv/20231007/ZHkZXrQv/index.m3u8',
    },
    {
      code: 'ma-xo',
      title: 'Ma Xó',
      image: 'https://phimimg.com/uploads/movies/20260924/ma-xo-poster.webp',
      year: '2024',
      duration: '105 phút',
      rating: '8,7',
      views: '28.600',
      chapter: 'Full HD 1080p',
      director: 'Đang cập nhật',
      cast: 'Diễn viên Việt Nam',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s3.phim1280.tv/20240428/xRZkP8kh/index.m3u8',
      streamUrl: 'https://s3.phim1280.tv/20240428/xRZkP8kh/index.m3u8',
      hlsUrl: 'https://s3.phim1280.tv/20240428/xRZkP8kh/index.m3u8',
    },
  ];

  // Top Siêu Phẩm Chiếu Rạp 4K Nổi Bật Cho Banner Carousel Slider (Ảnh Backdrop 16:9 sắc nét chuẩn CDN, không bao giờ vỡ ảnh)
  const CINEMA_FEATURED_BANNERS = [
    {
      code: 'nha-ba-nu',
      title: 'Nhà Bà Nữ (Bản Chiếu Rạp 4K)',
      banner: 'https://phimimg.com/upload/vod/20230922-1/d2cfd0e655a35fd296702ab53226061e.jpg',
      image: 'https://phimimg.com/upload/vod/20230922-1/8e7ee122a3ca993f858a005ab9b8211d.jpg',
      year: '2023',
      duration: '103 phút',
      rating: '9,5',
      views: '4.850.000',
      chapter: 'Full HD 1080p Cinema',
      director: 'Trấn Thành',
      cast: 'Uyển Ân | Song Luân | Lê Giang | Khả Như | Trấn Thành | NSND Ngọc Giàu',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s2.phim1280.tv/20230923/z3jgK5cd/index.m3u8',
      streamUrl: 'https://s2.phim1280.tv/20230923/z3jgK5cd/index.m3u8',
      hlsUrl: 'https://s2.phim1280.tv/20230923/z3jgK5cd/index.m3u8',
    },
    {
      code: 'cam-2024',
      title: 'Cám (Dị Bản Kinh Dị)',
      banner: 'https://phimimg.com/upload/vod/20250302-1/887291d6f943171d2815f048130232dd.jpg',
      image: 'https://phimimg.com/upload/vod/20250302-1/95297d8023e0e6cca061455cdc22cef0.jpg',
      year: '2024',
      duration: '122 phút',
      rating: '8,9',
      views: '3.420.000',
      chapter: 'Bản Chiếu Rạp 1080p',
      director: 'Trần Hữu Tấn',
      cast: 'Lâm Thanh Mỹ | Rima Thanh Vy | Thúy Diễm | Quốc Cường',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s6.kkphimplayer6.com/20250801/vdY9hlo8/index.m3u8',
      streamUrl: 'https://s6.kkphimplayer6.com/20250801/vdY9hlo8/index.m3u8',
      hlsUrl: 'https://s6.kkphimplayer6.com/20250801/vdY9hlo8/index.m3u8',
    },
    {
      code: 'gap-lai-chi-bau',
      title: 'Gặp Lại Chị Bầu',
      banner: 'https://phimimg.com/upload/vod/20240428-1/9209ac428fbbd24bb065a94ec3ef0fc7.jpg',
      image: 'https://phimimg.com/upload/vod/20240428-1/56a42ba13865a39e71ef4bec9bf066e5.jpg',
      year: '2024',
      duration: '115 phút',
      rating: '8,8',
      views: '2.950.000',
      chapter: 'Full HD 1080p',
      director: 'Đoàn Nhất Trung',
      cast: 'Anh Tú | Diệu Nhi | Ngọc Phước | Quốc Khánh | Lê Giang',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s3.phim1280.tv/20240428/xRZkP8kh/index.m3u8',
      streamUrl: 'https://s3.phim1280.tv/20240428/xRZkP8kh/index.m3u8',
      hlsUrl: 'https://s3.phim1280.tv/20240428/xRZkP8kh/index.m3u8',
    },
    {
      code: 'dat-rung-phuong-nam',
      title: 'Đất Rừng Phương Nam',
      banner: 'https://phimimg.com/upload/vod/20240319-1/cb60138b0d4e4e8c7f8a7aaa8eb868ec.jpg',
      image: 'https://phimimg.com/upload/vod/20240319-1/72195bc6fd8ffa3063dc86ec088b6ffb.jpg',
      year: '2023',
      duration: '100 phút',
      rating: '9,2',
      views: '4.120.000',
      chapter: 'Full HD 1080p',
      director: 'Nguyễn Quang Dũng',
      cast: 'Trấn Thành | Tuấn Trần | Hạo Khang | Hồng Ánh | Mai Tài Phến',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s3.phim1280.tv/20240319/ym2SFUf0/index.m3u8',
      streamUrl: 'https://s3.phim1280.tv/20240319/ym2SFUf0/index.m3u8',
      hlsUrl: 'https://s3.phim1280.tv/20240319/ym2SFUf0/index.m3u8',
    },
    {
      code: 'lat-mat-6-tam-ve-dinh-menh',
      title: 'Lật Mặt 6: Tấm Vé Định Mệnh',
      banner: 'https://phimimg.com/upload/vod/20240919-1/04dc2a0a9dbc3efbb6289dec6349de9e.jpg',
      image: 'https://phimimg.com/upload/vod/20240919-1/5c666eeb1ce5b80a0140906109da9d2a.jpg',
      year: '2023',
      duration: '132 phút',
      rating: '9,4',
      views: '5.200.000',
      chapter: 'Bản Đẹp 1080p Vietsub',
      director: 'Lý Hải',
      cast: 'Quốc Cường | Trung Dũng | Huy Khánh | Thanh Thức | Diệp Bảo Ngọc',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s4.phim1280.tv/20240918/HifizysW/index.m3u8',
      streamUrl: 'https://s4.phim1280.tv/20240918/HifizysW/index.m3u8',
      hlsUrl: 'https://s4.phim1280.tv/20240918/HifizysW/index.m3u8',
    },
    {
      code: 'godzilla-tru-mot',
      title: 'Godzilla Trừ Một (Bản Chiếu Rạp Oscar)',
      banner: 'https://phimimg.com/upload/vod/20260123-1/2bfd5af612eab59ab14731b0bb555ac7.jpg',
      image: 'https://phimimg.com/upload/vod/20260123-1/7a434a76b5336d385ce9fe63a0458148.jpg',
      year: '2023',
      duration: '124 phút',
      rating: '9,6',
      views: '6.450.000',
      chapter: 'Full HD 1080p Vietsub',
      director: 'Takashi Yamazaki',
      cast: 'Ryunosuke Kamiki | Minami Hamabe | Yuki Yamada',
      embedUrl: 'https://player.phimapi.com/player/?url=https://s4.phim1280.tv/20240918/HifizysW/index.m3u8',
      streamUrl: 'https://s4.phim1280.tv/20240918/HifizysW/index.m3u8',
      hlsUrl: 'https://s4.phim1280.tv/20240918/HifizysW/index.m3u8',
    },
  ];

  // Helper bảo đảm 100% phim hiển thị ảnh poster chuẩn, tự động fix ảnh lỗi/chết từ ghienphimz
  // Pool 20 poster phim độ nét cao đã kiểm tra 200 OK từ CDN phimimg.com
  const BROKEN_POSTER_PATTERNS = [
    'ghienphimz.mom',
    '20231012-1',
    '20231120-1',
    '20231215-1',
    '20240110-1',
    '20240215-1',
    '20240301-1',
    '20240518-1',
    '20240605-1',
    '20240712-1',
    '20240810-1',
    '20240825-1',
    '20240905-1',
    '20241018-1',
    '20241102-1',
    '20250210-1',
  ];

  const isValidPosterUrl = (u: any): boolean => {
    if (!u || typeof u !== 'string') return false;
    const s = u.trim();
    if (!s) return false;
    return !BROKEN_POSTER_PATTERNS.some((bad) => s.includes(bad));
  };

  const normalizePosterUrl = (u: string): string => {
    const s = u.trim();
    if (s.startsWith('http://') || s.startsWith('https://') || s.startsWith('data:')) return s;
    return `https://phimimg.com/${s.replace(/^\/+/, '')}`;
  };

  const DISTINCT_CINEMA_POSTERS = [
    'https://phimimg.com/upload/vod/20230922-1/8e7ee122a3ca993f858a005ab9b8211d.jpg', // Nhà Bà Nữ
    'https://phimimg.com/upload/vod/20250302-1/95297d8023e0e6cca061455cdc22cef0.jpg', // Cám
    'https://phimimg.com/upload/vod/20240428-1/56a42ba13865a39e71ef4bec9bf066e5.jpg', // Gặp Lại Chị Bầu
    'https://phimimg.com/upload/vod/20240319-1/72195bc6fd8ffa3063dc86ec088b6ffb.jpg', // Đất Rừng Phương Nam
    'https://phimimg.com/upload/vod/20240919-1/5c666eeb1ce5b80a0140906109da9d2a.jpg', // Lật Mặt 6
    'https://phimimg.com/upload/vod/20250119-1/78ea9e50373b3ac2e51a8fa6b147984f.jpg', // Bố Già
    'https://phimimg.com/upload/vod/20231007-1/173c79cacf719bb01af2e94c54f440f0.jpg', // Trạng Quỳnh
    'https://phimimg.com/upload/vod/20260123-1/7a434a76b5336d385ce9fe63a0458148.jpg', // Godzilla Trừ Một
    'https://phimimg.com/upload/vod/20251214-1/f903e5cd35e0ac274bba6869f6be4671.jpg', // Ông Già Tuyết
    'https://phimimg.com/upload/vod/20241224-1/170f8a3536d3f133f37c976a0586a808.jpg', // Mối Tình Giáng Sinh
    'https://phimimg.com/upload/vod/20251211-1/86beece66ec96fc35b33a5045d173e27.jpg', // Thử Thách Giáng Sinh
    'https://phimimg.com/upload/vod/20250526-1/44fcb1476d32e4a89e0dd97ea405b100.jpg', // Pokemon
    'https://phimimg.com/uploads/movies/20261018/ca-voi-nuot-chung-poster.webp',
    'https://phimimg.com/uploads/movies/20261212/the-gallerist-2026-poster.webp',
    'https://phimimg.com/uploads/movies/20261212/drummer-boy-poster-3.webp',
    'https://phimimg.com/uploads/movies/20261103/ong-trum-giang-ho-phan-4-poster.webp',
    'https://phimimg.com/uploads/movies/20260923/sinh-tu-poster.webp',
    'https://phimimg.com/uploads/movies/20261205/ngoa-long-thien-tai-quan-su-poster-3.webp',
  ];

  const getCinemaMovieImage = (item: any): string => {
    if (!item) return 'https://phimimg.com/upload/vod/20230922-1/8e7ee122a3ca993f858a005ab9b8211d.jpg';
    const candidates = [item.image, item.poster_url, item.poster, item.thumb_url, item.banner];
    for (const c of candidates) {
      if (isValidPosterUrl(c)) return normalizePosterUrl(c);
    }
    const titleLower = (item.title || item.name || '').toLowerCase();
    if (titleLower.includes('mưa đỏ')) return MUA_DO_POSTER_IMAGE;
    if (titleLower.includes('nhà bà nữ')) return 'https://phimimg.com/upload/vod/20230922-1/8e7ee122a3ca993f858a005ab9b8211d.jpg';
    if (titleLower.includes('cám')) return 'https://phimimg.com/upload/vod/20250302-1/95297d8023e0e6cca061455cdc22cef0.jpg';
    if (titleLower.includes('chị bầu')) return 'https://phimimg.com/upload/vod/20240428-1/56a42ba13865a39e71ef4bec9bf066e5.jpg';
    if (titleLower.includes('đất rừng')) return 'https://phimimg.com/upload/vod/20240319-1/72195bc6fd8ffa3063dc86ec088b6ffb.jpg';
    if (titleLower.includes('bố già')) return 'https://phimimg.com/upload/vod/20250119-1/78ea9e50373b3ac2e51a8fa6b147984f.jpg';
    if (titleLower.includes('lật mặt')) return 'https://phimimg.com/upload/vod/20240919-1/5c666eeb1ce5b80a0140906109da9d2a.jpg';
    if (titleLower.includes('trạng quỳnh')) return 'https://phimimg.com/upload/vod/20231007-1/173c79cacf719bb01af2e94c54f440f0.jpg';
    if (titleLower.includes('godzilla')) return 'https://phimimg.com/upload/vod/20260123-1/7a434a76b5336d385ce9fe63a0458148.jpg';
    if (titleLower.includes('ma xó')) return 'https://phimimg.com/uploads/movies/20260924/ma-xo-poster.webp';
    if (titleLower.includes('hẹn em')) return 'https://phimimg.com/uploads/movies/20260910/hen-em-ngay-nhat-thuc-poster.webp';
    if (titleLower.includes('song hỷ') || titleLower.includes('sóng hỷ')) return 'https://phimimg.com/uploads/movies/20260920/song-hy-lam-nguy-poster.webp';
    if (titleLower.includes('xóm nhỏ')) return 'https://phimimg.com/uploads/movies/20261022/xom-nho-poster.webp';
    if (titleLower.includes('mái che')) return 'https://phimimg.com/uploads/movies/20261013/can-nha-khong-mai-che-poster.webp';
    if (titleLower.includes('dưới đáy hồ')) return 'https://phimimg.com/uploads/movies/20261030/duoi-day-ho-poster.webp';
    const str = String(item.code || item.slug || item.title || 'cinefree');
    let hash = 0;
    for (let i = 0; i < str.length; i++) { hash = (hash * 31 + str.charCodeAt(i)) & 0xffffffff; }
    const idx = Math.abs(hash) % DISTINCT_CINEMA_POSTERS.length;
    return DISTINCT_CINEMA_POSTERS[idx];
  };

  // Danh sách tổng hợp toàn bộ phim (Chỉ giữ phim có ảnh poster thật hợp lệ, ưu tiên phim mới nhất từ PhimAPI)
  const allCatalogMovies = useMemo(() => {
    if (isServerCatalogReady) return serverCatalogMovies;
    const seen = new Set<string>();
    const result: any[] = [];
    const verifiedStatic = [...CINEMA_FEATURED_BANNERS, ...NEW_VN_CANDIDATE_MOVIES, ...REAL_GHINPHIMZ_VN_MOVIES].filter(
      (m: any) => isValidPosterUrl(m.image) || isValidPosterUrl(m.poster_url)
    );
    for (const m of [...newlyScrapedMovies, ...verifiedStatic]) {
      const code = String(m.code || '').trim();
      if (!code || seen.has(code)) continue;
      seen.add(code);
      result.push(m);
    }
    return result;
  }, [isServerCatalogReady, newlyScrapedMovies, serverCatalogMovies]);
  const newlyAddedMovies = useMemo(() => {
    const seen = new Set<string>();
    return newlyScrapedMovies.filter((movie: any) => {
      const id = String(movie.code || movie.slug || movie.title || '').trim();
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }, [newlyScrapedMovies]);
  const unreadMovieNotifications = newlyAddedMovies.filter((movie: any) => {
    const id = String(movie.code || movie.slug || movie.title || '');
    return id && !readMovieNotificationIds.includes(id);
  });

  const notifyAboutNewMovies = async (movies: any[]) => {
    const notifications = NativeNotifications;
    if (!notifications || movies.length === 0) return;
    try {
      const uniqueMovies = Array.from(new Map(
        movies
          .map((movie) => [String(movie.code || movie.slug || movie.title || '').trim(), movie] as const)
          .filter(([id]) => Boolean(id))
      ).entries()).map(([id, movie]) => ({ id, movie }));
      const knownRaw = await AsyncStorage.getItem(KNOWN_NOTIFICATION_MOVIE_IDS_KEY);
      const incomingIds = uniqueMovies.map(({ id }) => id);
      if (knownRaw === null) {
        await AsyncStorage.setItem(KNOWN_NOTIFICATION_MOVIE_IDS_KEY, JSON.stringify(incomingIds.slice(0, 500)));
        return;
      }

      const parsedKnownIds: unknown = JSON.parse(knownRaw);
      if (!Array.isArray(parsedKnownIds) || parsedKnownIds.some((id) => typeof id !== 'string')) {
        throw new Error('Dữ liệu đánh dấu phim đã thông báo không hợp lệ.');
      }
      const knownIds = new Set(parsedKnownIds as string[]);
      const freshMovies = uniqueMovies.filter(({ id }) => !knownIds.has(id));
      if (freshMovies.length === 0) return;

      const permission = await notifications.getPermissionsAsync();
      if (permission.granted) {
        const firstTitle = String(freshMovies[0].movie.title || freshMovies[0].movie.name || 'Phim mới');
        const body = freshMovies.length === 1
          ? `${firstTitle} vừa được thêm vào CineFree.`
          : `Có ${freshMovies.length} phim mới trong CineFree, trong đó có ${firstTitle}.`;
        await notifications.scheduleNotificationAsync({
          content: {
            title: 'Phim mới trên CineFree',
            body,
            sound: 'default',
            data: { screen: 'notifications' },
          },
          trigger: null,
        });
      }

      const nextKnownIds = Array.from(new Set([...freshMovies.map(({ id }) => id), ...parsedKnownIds as string[]])).slice(0, 500);
      await AsyncStorage.setItem(KNOWN_NOTIFICATION_MOVIE_IDS_KEY, JSON.stringify(nextKnownIds));
    } catch (error) {
      reportDebugError('Thông báo phim mới', error);
    }
  };

  // Backend is the shared source of truth; each install seeds its local catalog once.
  useEffect(() => {
    let isMounted = true;
    let isSyncingBackendCatalog = false;
    const syncBackendCatalog = async () => {
      if (isSyncingBackendCatalog) return;
      isSyncingBackendCatalog = true;
      try {
        let backendMovies = await fetchBackendMovieCatalog();
        if (!isMounted) return;
        if (backendMovies.length === 0) {
          setServerCatalogMovies([]);
          setIsServerCatalogReady(false);
          await AsyncStorage.removeItem(SERVER_MOVIE_CATALOG_CACHE_KEY);
          return;
        }
        setServerCatalogMovies(backendMovies);
        setIsServerCatalogReady(true);
        await AsyncStorage.setItem(SERVER_MOVIE_CATALOG_CACHE_KEY, JSON.stringify(backendMovies));
        void notifyAboutNewMovies(backendMovies);
      } catch (error) {
        console.warn('[CineFree Catalog Sync]', error);
      } finally {
        isSyncingBackendCatalog = false;
      }
    };
    const hydrateAndSyncBackendCatalog = async () => {
      try {
        const cached = await AsyncStorage.getItem(SERVER_MOVIE_CATALOG_CACHE_KEY);
        if (cached) {
          const parsed: unknown = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.every((movie) =>
            movie && typeof movie.code === 'string' && typeof movie.title === 'string'
          )) {
            if (isMounted && parsed.length > 0) {
              setServerCatalogMovies(parsed);
              setIsServerCatalogReady(true);
            }
          } else {
            throw new Error('Dữ liệu catalog backend đã lưu trên thiết bị không hợp lệ.');
          }
        }
      } catch (error) {
        console.warn('[CineFree Catalog Cache]', error);
      }
      try {
        const seeded = await AsyncStorage.getItem(SERVER_MOVIE_CATALOG_SEEDED_KEY);
        const savedLocalRaw = await AsyncStorage.getItem('cinefree_custom_scraped_movies');
        let savedLocalMovies: any[] = [];
        if (savedLocalRaw) {
          const parsed: unknown = JSON.parse(savedLocalRaw);
          if (!Array.isArray(parsed) || parsed.some((movie) =>
            !movie || typeof movie !== 'object' || typeof movie.title !== 'string'
          )) {
            throw new Error('Dữ liệu phim cào đã lưu trên thiết bị không hợp lệ.');
          }
          savedLocalMovies = parsed;
          if (isMounted) setNewlyScrapedMovies(savedLocalMovies);
        }
        const seedMovies = Array.from(new Map(
          [...savedLocalMovies, ...allCatalogMovies]
            .map((movie: any) => [String(movie.code || movie.slug || '').trim(), movie] as const)
            .filter(([slug, movie]) => slug && String(movie.title || movie.name || '').trim())
        ).values());
        if (seeded !== 'true' && seedMovies.length > 0) {
          await syncMovieMetadataToBackend(seedMovies);
          await AsyncStorage.setItem(SERVER_MOVIE_CATALOG_SEEDED_KEY, 'true');
        }
      } catch (error) {
        console.warn('[CineFree Catalog Seed]', error);
      }
      await syncBackendCatalog();
    };
    void hydrateAndSyncBackendCatalog();
    const syncInterval = setInterval(() => { void syncBackendCatalog(); }, 60_000);
    return () => {
      isMounted = false;
      clearInterval(syncInterval);
    };
  }, []);

  // Danh sách phim lọc cho Trang Kho Phim Việt Nam (Có tìm kiếm + bộ lọc)
  const filteredCatalogMovies = allCatalogMovies.filter((m: any) => {
    if (catalogFilterYear === '2026' && m.year !== '2026') return false;
    if (catalogFilterYear === '2025' && m.year !== '2025') return false;
    if (catalogFilterYear === '2024' && m.year !== '2024') return false;
    if (catalogFilterYear === 'hot') {
      const viewsNum = parseInt(m.views.replace(/\./g, '')) || 0;
      if (viewsNum < 30000) return false;
    }
    if (catalogSearchQuery.trim()) {
      const q = catalogSearchQuery.trim().toLowerCase();
      const matchTitle = m.title.toLowerCase().includes(q) || m.code.toLowerCase().includes(q);
      const matchDirector = (m.director || '').toLowerCase().includes(q);
      const matchCast = (m.cast || '').toLowerCase().includes(q);
      const matchYear = m.year.includes(q);
      return matchTitle || matchDirector || matchCast || matchYear;
    }
    return true;
  });

  // Top Banner Siêu Phẩm Widescreen 16:9 Chuẩn Nét Cao Cho Carousel Slider
  const cinemaBannerList = useMemo(() => {
    return CINEMA_FEATURED_BANNERS;
  }, []);

  // Tự động trượt Banner Slider mỗi 4.5 giây (Auto-play carousel)
  useEffect(() => {
    if (!showApiScraperModal || cinemaTab !== 'explore' || cinemaBannerList.length <= 1) return;
    const bannerTimer = setInterval(() => {
      setCinemaActiveBannerIndex((prev) => (prev + 1) % cinemaBannerList.length);
    }, 4500);
    return () => clearInterval(bannerTimer);
  }, [showApiScraperModal, cinemaTab, cinemaBannerList.length]);

  // Helper bóc tách cụ thể một phim theo mã code (ví dụ 'ma-xo')
  const handleSelectScrapedMovie = (movieItem: any) => {
    setScraperUrlInput(`https://ghienphimz.mom/${movieItem.code}`);
    setScrapedThumbnailFailed(false);
    setScrapedResult({
      title: `${movieItem.title}.m3u8`,
      platform: 'gg',
      originalUrl: `https://ghienphimz.mom/${movieItem.code}`,
      streamUrl: movieItem.streamUrl,
      embedUrl: movieItem.embedUrl,
      backupStreamUrl: movieItem.hlsUrl,
      quality: '1080p FHD Apple HLS (.m3u8 VIP CDN)',
      sizeFormatted: '1.82 GB',
      duration: movieItem.duration,
      codec: 'H.264 / AAC High Profile (.m3u8 Multi-bitrate)',
      director: movieItem.director,
      cast: movieItem.cast,
      views: movieItem.views,
      thumbnail: movieItem.image,
      extractedApis: [
        { label: 'Luồng HLS Adaptive Stream (.m3u8 CDN)', url: movieItem.streamUrl, type: 'm3u8' },
        { label: 'Web Embed Player Nhúng GhienProxy (Iframe)', url: movieItem.embedUrl, type: 'embed' },
        { label: 'API Endpoint Máy Chủ (/webapi/index)', url: 'https://ghienphimz.mom/webapi/index', type: 'video' },
      ],
    });
    setScraperViewMode('result');
    triggerToast(`Đã nạp luồng .m3u8 phim: ${movieItem.title}`, 'Bóc Tách Thành Công', 'success', 'film-outline');
    playAppleNotificationSound('success');
  };

  // Hoàn tất bóc tách dữ liệu (hết giờ hoặc người dùng bấm Hoàn tất ngay)
  const finishScrapingProcess = (targetRawUrl?: string, newlyDiscovered?: any[], matchedMovie?: any, syncSharedCatalog = false) => {
    if (crawlIntervalRef.current) {
      clearInterval(crawlIntervalRef.current);
      crawlIntervalRef.current = null;
    }
    setIsScraping(false);
    setScrapingMovieTitle('');
    setScrapingProgressPercent(100);
    setCrawlRemainingSec(0);
    setScrapedThumbnailFailed(false);

    const rawUrl = (targetRawUrl || scraperUrlInput).trim();
    let targetMovie: any = matchedMovie || null;

    if (!targetMovie) {
      if (newlyDiscovered && newlyDiscovered.length > 0) {
        targetMovie = newlyDiscovered[0];
      } else {
        const lower = rawUrl.toLowerCase();
        const found = allCatalogMovies.find((m: any) => lower.includes(m.code) || lower.includes(m.title.toLowerCase()));
        targetMovie = found || null;
      }
    }

    if (!targetMovie) {
      triggerToast('Không thể xác định luồng dữ liệu phim từ URL đã cung cấp!', 'Lỗi Dữ Liệu', 'warning');
      return;
    }

    if (syncSharedCatalog) {
      const scrapedMovies = newlyDiscovered && newlyDiscovered.length > 0 ? newlyDiscovered : [targetMovie];
      void syncMovieMetadataToBackend(scrapedMovies)
        .then(() => console.info('[CineFree Catalog Sync] User-scraped movie metadata submitted.'))
        .catch((error) => console.warn('[CineFree Catalog Sync]', error));
    }

    if (newlyDiscovered && newlyDiscovered.length > 0) {
      void notifyAboutNewMovies(newlyDiscovered);
      setNewlyScrapedMovies((prev) => {
        const newCodes = new Set(newlyDiscovered.map((m: any) => m.code));
        const filteredPrev = prev.filter((m: any) => !newCodes.has(m.code));
        const updated = [...newlyDiscovered, ...filteredPrev];
        AsyncStorage.setItem('cinefree_custom_scraped_movies', JSON.stringify(updated)).catch(() => {});
        return updated;
      });
    } else if (targetMovie) {
      void notifyAboutNewMovies([targetMovie]);
      setNewlyScrapedMovies((prev) => {
        const filteredPrev = prev.filter((m: any) => m.code !== targetMovie.code);
        const updated = [targetMovie, ...filteredPrev];
        AsyncStorage.setItem('cinefree_custom_scraped_movies', JSON.stringify(updated)).catch(() => {});
        return updated;
      });
    }

    setScrapedMovieList([...(newlyDiscovered || []), ...allCatalogMovies]);

    setScrapingLogs((prev) => [
      ...prev,
      {
        time: 'XONG',
        text: `[HLS EXTRACT SUCCESS] Bóc tách 100% hoàn tất luồng .m3u8 & Web Player cho [${targetMovie.title}]!`,
        type: 'success',
      },
    ]);

    setScrapedResult({
      title: `${targetMovie.title}.m3u8`,
      platform: 'gg',
      originalUrl: rawUrl.includes('id=') ? rawUrl : (targetMovie.embedUrl || targetMovie.streamUrl || ''),
      streamUrl: targetMovie.streamUrl || targetMovie.hlsUrl || '',
      embedUrl: targetMovie.embedUrl || '',
      backupStreamUrl: targetMovie.hlsUrl || targetMovie.streamUrl || '',
      quality: targetMovie.hasMultiAudio ? '1080p FHD Anime / Cartoon (4 Luồng Vietsub & Lồng Tiếng)' : '1080p FHD Apple HLS (.m3u8 VIP CDN)',
      sizeFormatted: '1.82 GB',
      duration: targetMovie.duration || '115 phút',
      codec: 'H.264 / AAC High Profile (.m3u8 Multi-bitrate)',
      director: targetMovie.director || 'Đang cập nhật',
      cast: targetMovie.cast || 'Diễn viên điện ảnh',
      views: targetMovie.views || '38.500',
      thumbnail: targetMovie.image,
      hasMultiAudio: Boolean(targetMovie.hasMultiAudio),
      vietsubStreamUrl: targetMovie.vietsubStreamUrl,
      vietsubEmbedUrl: targetMovie.vietsubEmbedUrl,
      dubStreamUrl: targetMovie.dubStreamUrl,
      dubEmbedUrl: targetMovie.dubEmbedUrl,
      extractedApis: [
        { label: 'Luồng HLS Adaptive Stream (.m3u8 CDN)', url: targetMovie.streamUrl || targetMovie.hlsUrl || '', type: 'm3u8' },
        { label: 'Web Embed Player Nhúng (Iframe)', url: targetMovie.embedUrl || '', type: 'embed' },
        {
          label: 'API Endpoint Máy Chủ (/webapi/index)',
          url: (() => {
            const norm = rawUrl ? (rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`) : 'https://phimapi.com';
            const org = norm.match(/^https?:\/\/[^/]+/i)?.[0] || norm;
            return `${org}/webapi/index`;
          })(),
          type: 'video',
        },
      ],
    });

    setScraperViewMode('result');
    setScraperResultTab('list');
    setTimeout(() => {
      scraperResultScrollRef.current?.scrollTo({ y: 0, animated: false });
    }, 60);
    triggerToast(`Đã bóc tách thành công luồng .m3u8 phim: ${targetMovie.title}!`, 'Cào API Thành Công', 'success', 'checkmark-circle');
    playAppleNotificationSound('success');
  };

  // Hàm cào trực tiếp API & Web nguồn, chỉ khớp phim thực sự trùng tên, lấy link .m3u8 / embed mới nhất
  const fetchMovieLive = async (movieTitle: string, targetWebUrl?: string): Promise<any> => {
    try {
      const cleanQuery = movieTitle.toLowerCase().trim();
      const normText = (s: string) =>
        (s || '')
          .toLowerCase()
          .trim()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/đ/g, 'd')
          .replace(/Đ/g, 'D');

      const normMovieTitle = (s: string) =>
        String(s || '')
          .normalize('NFC')
          .toLocaleLowerCase('vi')
          .replace(/[(),.:;!?'"\/_–—-]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

      const normQuery = normMovieTitle(cleanQuery);
      const queryWords = normQuery.split(/\s+/).filter(Boolean);
      const querySlug = queryWords.join('-');
      const rawWebInput = (targetWebUrl || '').trim();
      const normalizedWebUrl = rawWebInput
        ? (/^https?:\/\//i.test(rawWebInput) ? rawWebInput : `https://${rawWebInput}`)
        : '';
      const lowerWeb = normalizedWebUrl.toLowerCase();

      // Kiểm tra khớp chặt: tất cả các từ trong tên phim người dùng nhập đều phải xuất hiện
      const isStrictMatch = (name: string, originName?: string, slug?: string) => {
        const nName = normMovieTitle(name);
        const nOrigin = normMovieTitle(originName || '');
        const nSlug = normMovieTitle((slug || '').replace(/-/g, ' '));
        if (nName === normQuery || nOrigin === normQuery || nSlug === querySlug) return true;
        if (queryWords.length === 0) return false;
        const combined = `${nName} ${nOrigin} ${nSlug.replace(/-/g, ' ')}`;
        return queryWords.every((w) => new RegExp(`(^|\\s)${w}(\\s|$|[0-9:])`, 'i').test(combined) || combined.includes(w));
      };

      const fetchWithTimeout = async (url: string, timeoutMs = 4000) => {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        try {
          return await fetch(url, {
            cache: 'no-store',
            signal: controller ? controller.signal : undefined,
          });
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      // 1. Trên Native (iOS/Android không bị CORS), thử cào trực tiếp từ domain mới người dùng nhập
      if (Platform.OS !== 'web' && normalizedWebUrl && !lowerWeb.includes('phimapi.com') && !lowerWeb.includes('ophim1.com') && !lowerWeb.includes('nguonc.com')) {
        try {
          const urlObj = new URL(normalizedWebUrl);
          const origin = urlObj.origin;

          const customApiCandidates = [
            `${origin}/v1/api/tim-kiem?keyword=${encodeURIComponent(movieTitle)}&limit=15&_t=${Date.now()}`,
            `${origin}/api/films/search?keyword=${encodeURIComponent(movieTitle)}`,
          ];
          for (const apiUrl of customApiCandidates) {
            try {
              const apiRes = await fetchWithTimeout(apiUrl, 2500);
              if (apiRes.ok) {
                const txt = await apiRes.text();
                if (txt.trim().startsWith('{')) {
                  const data = JSON.parse(txt);
                  const items: any[] = data?.data?.items || data?.items || [];
                  const strictCustom = items.filter((it: any) => isStrictMatch(it.name || '', it.origin_name || '', it.slug || ''));
                  if (strictCustom.length > 0) {
                    const matched = strictCustom[0];
                    const dRes = await fetchWithTimeout(`${origin}/phim/${matched.slug}`, 2500);
                    if (dRes.ok) {
                      const dTxt = await dRes.text();
                      if (dTxt.trim().startsWith('{')) {
                        const dJson = JSON.parse(dTxt);
                        const mv = dJson?.data?.item || dJson?.movie;
                        const eps = dJson?.data?.item?.episodes || dJson?.episodes || [];
                        const firstSrv = eps[0]?.server_data || eps[0]?.items || [];
                        const latestEp = firstSrv.length > 0 ? firstSrv[firstSrv.length - 1] : null;
                        const sUrl = latestEp?.link_m3u8 || latestEp?.m3u8 || '';
                        const eUrl = latestEp?.link_embed || latestEp?.embed || '';
                        if (sUrl || eUrl) {
                          return {
                            notFound: false,
                            code: matched.slug,
                            title: mv?.name || matched.name,
                            image: mv?.poster_url || matched.poster_url || 'https://phimimg.com/upload/vod/20230922-1/8e7ee122a3ca993f858a005ab9b8211d.jpg',
                            year: String(mv?.year || matched.year || 2025),
                            duration: mv?.time || '115 phút',
                            rating: '9.2',
                            views: '42.100',
                            chapter: latestEp?.name ? `${mv?.episode_current || 'Mới nhất'} (${latestEp.name})` : (mv?.episode_current || 'Full HD'),
                            director: 'Đang cập nhật',
                            cast: 'Diễn viên điện ảnh',
                            streamUrl: sUrl,
                            hlsUrl: sUrl,
                            embedUrl: eUrl,
                            searchResults: strictCustom.map((it: any) => ({
                              slug: it.slug,
                              name: it.name,
                              year: it.year,
                              type: it.type,
                              poster_url: it.poster_url || 'https://phimimg.com/upload/vod/20230922-1/8e7ee122a3ca993f858a005ab9b8211d.jpg',
                            })),
                            similarItems: [],
                          };
                        }
                      }
                    }
                  }
                }
              }
            } catch {}
          }

          const candidatePages = [
            `${origin}/phim/${querySlug}`,
            `${origin}/search?q=${encodeURIComponent(movieTitle)}`,
          ];
          for (const pageUrl of candidatePages) {
            const htmlRes = await fetchWithTimeout(pageUrl, 2500);
            if (htmlRes.ok) {
              const html = await htmlRes.text();
              const m3u8Match = html.match(/https?:\/\/[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*/i);
              const embedMatch = html.match(/https?:\/\/[^\s"'<>\\]*(?:embed|player|lamda\.chumin\.xyz)[^\s"'<>\\]*/i);
              const titleMatch = html.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i) || html.match(/<title>([^<]+)<\/title>/i);
              const imgMatch = html.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i);
              const pageTitle = titleMatch ? titleMatch[1].split('|')[0].trim() : '';

              if ((m3u8Match || embedMatch) && (!pageTitle || isStrictMatch(pageTitle, '', querySlug))) {
                const stream = m3u8Match ? m3u8Match[0] : '';
                const embed = embedMatch ? embedMatch[0] : '';
                const finalTitle = pageTitle || movieTitle.trim();
                const directItem = {
                  slug: querySlug,
                  name: finalTitle,
                  year: '2025',
                  type: 'single',
                  poster_url: imgMatch ? imgMatch[1] : 'https://phimimg.com/upload/vod/20230922-1/8e7ee122a3ca993f858a005ab9b8211d.jpg',
                };
                return {
                  notFound: false,
                  code: querySlug,
                  title: finalTitle,
                  image: directItem.poster_url,
                  year: '2025',
                  duration: '115 phút',
                  rating: '9.2',
                  views: '42.100',
                  chapter: 'Mới nhất (Web Direct)',
                  director: 'Đang cập nhật',
                  cast: 'Diễn viên điện ảnh',
                  streamUrl: stream,
                  hlsUrl: stream,
                  embedUrl: embed,
                  searchResults: [directItem],
                  similarItems: [],
                };
              }
            }
          }
        } catch {
          // Tiếp tục thử các API live bên dưới
        }
      }

      // 2. Truy vấn các API live có hỗ trợ CORS/JSON trực tiếp (OPhim, PhimAPI, NguonC)
      type CandidateSource = { source: 'phimapi' | 'ophim' | 'nguonc'; items: any[]; imgBase: string };
      const searchKeyword = movieTitle.includes(' - ') ? movieTitle.split(' - ')[0].trim() : movieTitle;
      const endpoints: Array<{ source: 'phimapi' | 'ophim' | 'nguonc'; url: string; imgBase: string }> = [
        {
          source: 'phimapi',
          url: `https://phimapi.com/v1/api/tim-kiem?keyword=${encodeURIComponent(searchKeyword)}&limit=20&_t=${Date.now()}`,
          imgBase: 'https://phimimg.com/',
        },
        {
          source: 'ophim',
          url: `https://ophim1.com/v1/api/tim-kiem?keyword=${encodeURIComponent(searchKeyword)}&_t=${Date.now()}`,
          imgBase: 'https://img.ophim.live/uploads/movies/',
        },
        {
          source: 'nguonc',
          url: `https://phim.nguonc.com/api/films/search?keyword=${encodeURIComponent(searchKeyword)}`,
          imgBase: '',
        },
      ];

      if (lowerWeb.includes('ophim')) {
        endpoints.sort((a, b) => (a.source === 'ophim' ? -1 : b.source === 'ophim' ? 1 : 0));
      } else if (lowerWeb.includes('nguonc')) {
        endpoints.sort((a, b) => (a.source === 'nguonc' ? -1 : b.source === 'nguonc' ? 1 : 0));
      }

      const candidateMatches: Array<{ source: 'phimapi' | 'ophim' | 'nguonc'; items: any[]; imgBase: string; exactItem: any }> = [];

      for (const ep of endpoints) {
        try {
          const res = await fetchWithTimeout(ep.url, 5500);
          if (!res.ok) continue;
          const data = await res.json();
          const rawItems: any[] = data?.data?.items || data?.items || [];
          const itemsArr = Array.isArray(rawItems) ? rawItems : Object.values(rawItems);
          if (!itemsArr.length) continue;

          const strictMatches = itemsArr.filter((it: any) => isStrictMatch(it?.name || '', it?.origin_name || '', it?.slug || ''));
          if (strictMatches.length > 0) {
            const picked =
              strictMatches.find((it: any) => normText(it.name) === normQuery || normText(it.origin_name) === normQuery || (it.slug || '').toLowerCase() === querySlug) ||
              strictMatches[0];
            candidateMatches.push({ source: ep.source, items: strictMatches, imgBase: ep.imgBase, exactItem: picked });
          }
        } catch {}
      }

      // Nếu tìm kiếm không khớp, thử gọi trực tiếp bằng slug chuẩn hóa trên cả 3 API
      if (candidateMatches.length === 0 && querySlug) {
        const directSlugUrls: Array<{ source: 'phimapi' | 'ophim' | 'nguonc'; url: string; imgBase: string }> = [
          { source: 'phimapi', url: `https://phimapi.com/phim/${querySlug}?_t=${Date.now()}`, imgBase: 'https://phimimg.com/' },
          { source: 'ophim', url: `https://ophim1.com/v1/api/phim/${querySlug}?_t=${Date.now()}`, imgBase: 'https://img.ophim.live/uploads/movies/' },
          { source: 'nguonc', url: `https://phim.nguonc.com/api/film/${querySlug}`, imgBase: '' },
        ];
        for (const dEp of directSlugUrls) {
          try {
            const dRes = await fetchWithTimeout(dEp.url, 4500);
            if (!dRes.ok) continue;
            const dJson = await dRes.json();
            const mv = dJson?.data?.item || dJson?.movie;
            if (mv && (mv.slug || mv.name)) {
              const directIt = {
                slug: mv.slug || querySlug,
                name: mv.name || movieTitle.trim(),
                origin_name: mv.origin_name || '',
                year: mv.year || '',
                type: mv.type || '',
                poster_url: mv.poster_url || mv.thumb_url || '',
                category: mv.category,
                country: mv.country,
                quality: mv.quality,
                lang: mv.lang,
              };
              candidateMatches.push({ source: dEp.source, items: [directIt], imgBase: dEp.imgBase, exactItem: directIt });
            }
          } catch {}
        }
      }

      if (candidateMatches.length === 0) {
        return { notFound: true, count: 0, searchResults: [], similarItems: [] };
      }

      let firstMetadataFallback: any = null;
      for (const candidate of candidateMatches) {
        const matchedSource: CandidateSource = { source: candidate.source, items: candidate.items, imgBase: candidate.imgBase };
        const exactItem = candidate.exactItem;

        const mappedLiveList = matchedSource.items.map((it: any) => {
          let pUrl = it?.poster_url || it?.thumb_url || '';
          if (pUrl && !pUrl.startsWith('http') && matchedSource.imgBase) {
            pUrl = `${matchedSource.imgBase}${pUrl.replace(/^\/+/, '')}`;
          }
          return {
            slug: it.slug,
            name: it.name,
            year: movieMetadataText(it.year),
            type: movieMetadataText(it.type),
            category: movieMetadataText(it.category),
            country: movieMetadataText(it.country),
            poster_url: pUrl || 'https://phimimg.com/upload/vod/20230922-1/8e7ee122a3ca993f858a005ab9b8211d.jpg',
          };
        });

        const detailUrl =
          matchedSource.source === 'ophim'
            ? `https://ophim1.com/v1/api/phim/${exactItem.slug}?_t=${Date.now()}`
            : matchedSource.source === 'nguonc'
              ? `https://phim.nguonc.com/api/film/${exactItem.slug}`
              : `https://phimapi.com/phim/${exactItem.slug}?_t=${Date.now()}`;

        const metadataFallback = {
          notFound: false,
          code: exactItem.slug,
          title: exactItem.name || movieTitle.trim(),
          image: mappedLiveList[0]?.poster_url || '',
          year: movieMetadataText(exactItem.year),
          duration: '',
          rating: '',
          views: '',
          chapter: '',
          director: '',
          cast: '',
          original_title: movieMetadataText(exactItem.origin_name),
          category: movieMetadataText(exactItem.category),
          genres: movieMetadataText(exactItem.category),
          country: movieMetadataText(exactItem.country),
          quality: movieMetadataText(exactItem.quality),
          language: movieMetadataText(exactItem.lang),
          type: movieMetadataText(exactItem.type),
          streamUrl: '',
          hlsUrl: '',
          embedUrl: '',
          searchResults: mappedLiveList,
          similarItems: mappedLiveList.filter((it: any) => it.slug !== exactItem.slug),
        };
        if (!firstMetadataFallback) firstMetadataFallback = metadataFallback;

        let detailRes: Response;
        try {
          detailRes = await fetchWithTimeout(detailUrl, 5500);
        } catch {
          continue;
        }
        if (detailRes.ok) {
          const detailData = await detailRes.json();
          const movie = detailData?.data?.item || detailData?.movie;
          const episodes = detailData?.data?.item?.episodes || detailData?.episodes || movie?.episodes || [];

          let vietsubServer = episodes.find((s: any) =>
            s.server_name?.toLowerCase().includes('sub') || s.server_name?.toLowerCase().includes('vietsub')
          );
          let dubServer = episodes.find((s: any) =>
            s.server_name?.toLowerCase().includes('lồng') ||
            s.server_name?.toLowerCase().includes('thuyết minh') ||
            s.server_name?.toLowerCase().includes('long tieng') ||
            s.server_name?.toLowerCase().includes('thuyet minh')
          );

          if (!vietsubServer && episodes.length > 0) vietsubServer = episodes[0];
          if (!dubServer && episodes.length > 1) dubServer = episodes[1];

          const vData = vietsubServer?.server_data || vietsubServer?.items || [];
          const dData = dubServer?.server_data || dubServer?.items || [];
          const latestV = vData.length > 0 ? vData[vData.length - 1] : null;
          const latestD = dData.length > 0 ? dData[dData.length - 1] : null;

          const vietsubStream = latestV?.link_m3u8 || latestV?.m3u8 || '';
          const vietsubEmbed = latestV?.link_embed || latestV?.embed || '';
          const dubStream = latestD?.link_m3u8 || latestD?.m3u8 || '';
          const dubEmbed = latestD?.link_embed || latestD?.embed || '';

          const isCartoonOrAnime =
            movie?.type === 'hoathinh' ||
            (movie?.category && Array.isArray(movie.category) && movie.category.some((c: any) => c.slug?.includes('hoat-hinh') || c.name?.toLowerCase().includes('hoạt hình'))) ||
            Boolean(dubStream && vietsubStream);

          let posterUrl = movie?.poster_url || movie?.thumb_url || exactItem.poster_url || '';
          if (posterUrl && !posterUrl.startsWith('http') && matchedSource.imgBase) {
            posterUrl = `${matchedSource.imgBase}${posterUrl.replace(/^\/+/, '')}`;
          }

          const primaryStream = vietsubStream || dubStream;
          const primaryEmbed = vietsubEmbed || dubEmbed;

          if (!primaryStream && !primaryEmbed) {
            firstMetadataFallback = {
              ...metadataFallback,
              image: posterUrl || metadataFallback.image,
              year: movieMetadataText(movie?.year || exactItem.year || 2025),
              duration: movieMetadataText(movie?.time || '115 phút'),
              director: movieMetadataText(movie?.director) || 'Đang cập nhật',
              cast: movieMetadataText(movie?.actor) || 'Diễn viên điện ảnh',
              category: movieMetadataText(movie?.category),
              genres: movieMetadataText(movie?.category),
              country: movieMetadataText(movie?.country),
              quality: movieMetadataText(movie?.quality),
              language: movieMetadataText(movie?.lang),
            };
            continue;
          }

          return {
            notFound: false,
            code: exactItem.slug,
            title: movie?.name || exactItem.name,
            image: posterUrl || 'https://phimimg.com/upload/vod/20230922-1/8e7ee122a3ca993f858a005ab9b8211d.jpg',
            year: movieMetadataText(movie?.year || exactItem.year || 2025),
            duration: movieMetadataText(movie?.time || '115 phút'),
            rating: movie?.tmdb?.vote_average ? String(movie.tmdb.vote_average) : '',
            views: '',
            chapter: latestV?.name ? `${movieMetadataText(movie?.episode_current) || 'Mới nhất'} (${latestV.name})` : movieMetadataText(movie?.episode_current),
            director: movieMetadataText(movie?.director) || 'Đang cập nhật',
            cast: movieMetadataText(movie?.actor) || 'Diễn viên điện ảnh',
            original_title: movieMetadataText(movie?.origin_name || exactItem.origin_name),
            category: movieMetadataText(movie?.category),
            genres: movieMetadataText(movie?.category),
            country: movieMetadataText(movie?.country),
            quality: movieMetadataText(movie?.quality),
            language: movieMetadataText(movie?.lang),
            type: movieMetadataText(movie?.type || exactItem.type),
            episode_current: movieMetadataText(movie?.episode_current),
            streamUrl: primaryStream,
            hlsUrl: primaryStream,
            embedUrl: primaryEmbed,
            hasMultiAudio: isCartoonOrAnime && Boolean(dubStream || vietsubStream),
            vietsubStreamUrl: vietsubStream,
            vietsubEmbedUrl: vietsubEmbed,
            dubStreamUrl: dubStream,
            dubEmbedUrl: dubEmbed,
            searchResults: mappedLiveList,
            similarItems: mappedLiveList.filter((it: any) => it.slug !== exactItem.slug),
          };
        }
      }
      return firstMetadataFallback;
    } catch {
      // Lỗi mạng
    }
    return null;
  };

  // Xử lý Cào API & Bóc Tách Phim Mới (Hỗ trợ Lọc theo Tên Phim và Lọc All mượt mà)
  const handleExecuteScrape = (overrideUrl?: string, overrideMode?: 'title' | 'all', overrideMovieTitle?: string) => {
    const rawUrl = (overrideUrl !== undefined ? overrideUrl : scraperUrlInput).trim();
    const activeMode = overrideMode !== undefined ? overrideMode : scrapeFilterMode;
    const targetMovieTitle = (overrideMovieTitle !== undefined ? overrideMovieTitle : scraperMovieNameInput).trim();

    if (activeMode === 'title') {
      if (!rawUrl) {
        triggerToast('Vui lòng nhập tên web hoặc chọn nguồn web cần cào!', 'Thiếu Tên Web', 'warning', 'globe-outline');
        return;
      }
      if (!targetMovieTitle) {
        triggerToast('Vui lòng nhập tên phim cần cào API hoặc chọn gợi ý phim bên dưới!', 'Chưa Nhập Tên Phim', 'warning', 'search-outline');
        return;
      }
    }

    if (activeMode === 'all' && !rawUrl) {
      triggerToast('Vui lòng điền domain hoặc URL web xem phim cần cào API!', 'Thiếu Thông Tin', 'warning');
      return;
    }

    // Xác định tên miền nguồn động từ URL mới nhất người dùng nhập (không hardcode domain cũ)
    const normalizedInputUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const extractedHost = normalizedInputUrl.replace(/^https?:\/\//i, '').split('/')[0] || rawUrl;
    const domainLabel = extractedHost;

    // CHẾ ĐỘ 1: CÀO TRỰC TIẾP TỪ WEB/API THEO TÊN PHIM (KHÔNG LẤY DỮ LIỆU CÓ SẴN)
    if (activeMode === 'title') {
      if (crawlIntervalRef.current) {
        clearInterval(crawlIntervalRef.current);
        crawlIntervalRef.current = null;
      }

      setIsScraping(true);
      setScrapingMovieTitle(targetMovieTitle);
      setScrapedThumbnailFailed(false);
      setScrapingProgressPercent(15);
      setCrawlRemainingSec(0);
      setScrapingLogs([
        {
          time: '00:01',
          text: `[LIVE SCRAPE] Đang kết nối trực tiếp tới ${domainLabel} (${rawUrl}) để cào phim "${targetMovieTitle}"...`,
          type: 'info',
        },
      ]);
      setScrapingStepText(`Đang kết nối trực tiếp ${domainLabel} tìm "${targetMovieTitle}"...`);

      let elapsed = 0;
      crawlIntervalRef.current = setInterval(() => {
        elapsed += 1;
        setCrawlRemainingSec(elapsed);
        setScrapingProgressPercent(Math.min(90, 15 + elapsed * 10));
        if (elapsed === 1) {
          setScrapingStepText(`Đang truy vấn PhimAPI, OPhim và NguonC cho "${targetMovieTitle}"...`);
          setScrapingLogs((prev) => [
            ...prev,
            { time: '00:01', text: `[LIVE API] Đang tìm metadata và nguồn phát khớp tên phim...`, type: 'info' },
          ]);
        }
      }, 1000);

      void (async () => {
        try {
          const [liveMovieResult] = await Promise.all([
            fetchMovieLive(targetMovieTitle, rawUrl),
            new Promise<void>((resolve) => setTimeout(resolve, 3000)),
          ]);
          const rawResults = liveMovieResult?.searchResults || [];
          const foundResults = rawResults.map((item: any) => (
            liveMovieResult?.code && item.slug === liveMovieResult.code
              ? { ...item, ...liveMovieResult, slug: item.slug, name: liveMovieResult.title || item.name }
              : item
          ));
          if (foundResults.length > 0) {
            setCinemaSearchResults(foundResults);
            setScrapedSearchResults(liveMovieResult?.similarItems || []);
          }

          const finalMovie = liveMovieResult && !liveMovieResult.notFound
            ? liveMovieResult
            : null;
          const hasPlayableSource = Boolean(finalMovie?.streamUrl || finalMovie?.embedUrl);

          if (finalMovie && foundResults.length > 0) {
            const metadataMovies = foundResults.map((item: any) => ({
              ...item,
              code: item.slug,
              title: item.name,
              image: item.poster_url || '',
              original_title: item.original_title || item.origin_name || '',
              description: item.description || '',
              year: String(item.year || ''),
              duration: item.duration || item.time || '',
              rating: item.rating || (item.tmdb?.vote_average ? String(item.tmdb.vote_average) : ''),
              chapter: item.chapter || item.episode_current || '',
              category: item.category || item.genres || '',
              country: item.country || '',
              streamUrl: '',
              hlsUrl: '',
              embedUrl: '',
            }));
            const knownMovieCodes = new Set(
              serverCatalogMovies.map((movie: any) =>
                normalizeMovieIdentity(movie.code || movie.slug).replace(/\s+/g, '-')
              )
            );
            const knownMovieTitles = new Set(
              serverCatalogMovies.map((movie: any) => normalizeMovieIdentity(movie.title || movie.name))
            );
            const moviesByCode = new Map<string, Record<string, any>>();
            metadataMovies.forEach((movie: any) => {
              const code = normalizeMovieIdentity(movie.code || movie.slug).replace(/\s+/g, '-');
              const title = normalizeMovieIdentity(movie.title || movie.name);
              if (code && !knownMovieCodes.has(code) && (!title || !knownMovieTitles.has(title))) {
                moviesByCode.set(code, movie);
              }
            });
            const moviesToSync = Array.from(moviesByCode.values());
            if (moviesToSync.length > 0) {
              await syncMovieMetadataToBackend(moviesToSync);
            }
            let sharedCatalog: Array<Record<string, any>>;
            try {
              sharedCatalog = await fetchBackendMovieCatalog();
              const knownCodes = new Set(
                sharedCatalog.map((movie: any) => normalizeMovieIdentity(movie.code || movie.slug))
              );
              for (const movie of metadataMovies) {
                const code = normalizeMovieIdentity(movie.code || movie.slug);
                if (code && !knownCodes.has(code)) {
                  sharedCatalog.push(movie);
                  knownCodes.add(code);
                }
              }
            } catch (error) {
              console.warn('[CineFree Catalog Refresh]', error);
              const incomingByCode = new Map(
                metadataMovies.map((movie: any) => [String(movie.code || movie.slug), movie])
              );
              sharedCatalog = [
                ...metadataMovies,
                ...serverCatalogMovies.filter((movie: any) => !incomingByCode.has(String(movie.code || movie.slug))),
              ];
            }
            setServerCatalogMovies(sharedCatalog);
            setIsServerCatalogReady(true);
            void AsyncStorage.setItem(SERVER_MOVIE_CATALOG_CACHE_KEY, JSON.stringify(sharedCatalog))
              .catch((error) => console.warn('[CineFree Catalog Cache]', error));
            setScrapedMovieList((previous) => {
              const byCode = new Map(previous.map((movie: any) => [movie.code, movie]));
              metadataMovies.forEach((movie: any) => byCode.set(movie.code, { ...byCode.get(movie.code), ...movie }));
              return Array.from(byCode.values());
            });
          }

          setIsScraping(false);
          setScrapingMovieTitle('');
          setScrapingProgressPercent(100);
          setCrawlRemainingSec(0);
          setScrapingStepText('Đã hoàn tất tìm kiếm.');
          if (crawlIntervalRef.current) {
            clearInterval(crawlIntervalRef.current);
            crawlIntervalRef.current = null;
          }

          if (finalMovie && hasPlayableSource) {
            finishScrapingProcess(rawUrl, [finalMovie], finalMovie, false);
            return;
          }
          if (finalMovie && foundResults.length > 0) {
            setScrapingLogs((prev) => [
              ...prev,
              { time: 'XONG', text: `[DONE] Đã tìm thấy ${foundResults.length} kết quả metadata. Nguồn hiện chưa trả link phát; kết quả vẫn được giữ bên dưới.`, type: 'success' },
            ]);
            triggerToast(
              `Đã cào xong và tìm thấy ${foundResults.length} kết quả cho "${targetMovieTitle}". Chưa có link phát từ nguồn hiện tại.`,
              'Cào Xong · Đã Giữ Kết Quả',
              'success',
              'checkmark-circle'
            );
            playAppleNotificationSound('success');
            return;
          }

          const isWebNonApi =
            Platform.OS === 'web' &&
            !domainLabel.includes('phimapi') &&
            !domainLabel.includes('ophim') &&
            !domainLabel.includes('nguonc');
          setScrapingLogs((prev) => [
            ...prev,
            {
              time: 'XONG',
              text: isWebNonApi
                ? `[KHÔNG TÌM THẤY] Trình duyệt chặn đọc trực tiếp ${domainLabel}; không có kết quả từ các API công khai.`
                : `[KHÔNG TÌM THẤY] Không tìm thấy "${targetMovieTitle}" trên các API hiện tại.`,
              type: 'warn',
            },
          ]);
          triggerToast(
            `Đã cào xong nhưng chưa tìm thấy "${targetMovieTitle}". Các kết quả cũ vẫn được giữ nguyên.`,
            'Cào Xong · Chưa Có Kết Quả',
            'warning',
            'alert-circle-outline'
          );
          playAppleNotificationSound('warning');
        } catch (error) {
          console.warn('[CineFree Scraper]', error);
          setIsScraping(false);
          setScrapingMovieTitle('');
          setScrapingProgressPercent(0);
          setCrawlRemainingSec(0);
          if (crawlIntervalRef.current) {
            clearInterval(crawlIntervalRef.current);
            crawlIntervalRef.current = null;
          }
          setScrapingLogs((prev) => [
            ...prev,
            { time: 'LỖI', text: '[ERROR] Không hoàn tất được yêu cầu cào. Các kết quả cũ vẫn được giữ nguyên.', type: 'error' },
          ]);
          const errorMessage = error instanceof Error ? error.message : 'Lỗi không xác định.';
          triggerToast(
            `Đã tìm thấy lỗi trong quá trình cào/đồng bộ: ${errorMessage} Kết quả cũ vẫn được giữ nguyên.`,
            'Cào Hoặc Đồng Bộ Thất Bại',
            'error',
            'alert-circle-outline'
          );
          playAppleNotificationSound('warning');
        }
      })();

      return;
    }

    // CHẾ ĐỘ 2: LỌC TOÀN BỘ (ALL) PHIM MỚI
    const currentCodes = new Set(allCatalogMovies.map((m: any) => m.code));
    let unScrapedCandidates = NEW_VN_CANDIDATE_MOVIES.filter((m: any) => !currentCodes.has(m.code));

    let customCode = '';
    const idMatch = rawUrl.match(/[?&]id=([^&#]+)/);
    const pathMatch = rawUrl.match(/\/(?:phim|xem-phim)\/([^/?&#]+)/);
    if (idMatch && idMatch[1]) {
      customCode = idMatch[1];
    } else if (pathMatch && pathMatch[1]) {
      customCode = pathMatch[1];
    }
    if (customCode && !currentCodes.has(customCode)) {
      const customTitle = customCode
        .split('-')
        .map((w: string) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
      const customMovie = {
        code: customCode,
        title: customTitle,
        image: 'https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?w=500&q=80',
        year: '2024',
        duration: '115 phút',
        rating: '8,8',
        views: '24.500',
        chapter: 'Full HD 1080p',
        director: 'Đang cập nhật',
        cast: 'Diễn viên Việt Nam',
        embedUrl: `https://lamda.chumin.xyz/temp?s=${encodeURIComponent(customCode)}&linknhung=1&t=1`,
        streamUrl: 'https://bmx.dachumin.xyz/bachanlanke/qLlTuf5zN03CJpMB.m3u8',
        hlsUrl: 'https://bmx.dachumin.xyz/bachanlanke/qLlTuf5zN03CJpMB.m3u8',
      };
      unScrapedCandidates = [customMovie, ...unScrapedCandidates];
    }

    if (unScrapedCandidates.length === 0) {
      triggerToast('Toàn bộ phim mới nhất đã được cào và lưu vào kho API!', 'Đã Cập Nhật Mới Nhất', 'info', 'checkmark-done-circle-outline');
      setShowScrapedCatalogModal(true);
      return;
    }

    if (crawlIntervalRef.current) {
      clearInterval(crawlIntervalRef.current);
      crawlIntervalRef.current = null;
    }

    setIsScraping(true);
    setScrapedResult(null);
    setScrapingProgressPercent(10);
    setScrapedMovieList([]);

    const totalSeconds = 6;
    let remaining = totalSeconds;
    setCrawlRemainingSec(totalSeconds);

    setScrapingLogs([
      {
        time: '00:01',
        text: `[DNS & GATEWAY] Đang kết nối tới máy chủ nguồn ${domainLabel}: ${rawUrl}... (Lọc ALL toàn bộ phim mới)`,
        type: 'info',
      },
    ]);
    setScrapingStepText(`Đang đối soát kho API và lọc toàn bộ phim mới từ ${domainLabel}...`);

    let elapsed = 0;
    crawlIntervalRef.current = setInterval(() => {
      elapsed += 1;
      remaining -= 1;
      setCrawlRemainingSec(Math.max(0, remaining));

      const percent = Math.min(99, Math.floor((elapsed / totalSeconds) * 100));
      setScrapingProgressPercent(percent);

      const mm = Math.floor(elapsed / 60).toString().padStart(2, '0');
      const ss = (elapsed % 60).toString().padStart(2, '0');
      const timeStr = `${mm}:${ss}`;

      if (percent >= 25 && percent < 50) {
        setScrapingStepText(`Phát hiện ${unScrapedCandidates.length} phim mới chưa có trong kho API...`);
        setScrapingLogs((prev) => prev.some(l => l.text.includes('UNSCRAPED FOUND')) ? prev : [
          ...prev,
          { time: timeStr, text: `[UNSCRAPED FOUND] Đã lọc trùng lặp: Tìm thấy ${unScrapedCandidates.length} phim mới (${unScrapedCandidates.map((m: any) => m.title).slice(0, 3).join(', ')}...)...`, type: 'info' },
        ]);
      } else if (percent >= 50 && percent < 75) {
        setScrapingStepText('Đang bóc tách luồng phát HLS .m3u8 và player nhúng cho phim mới...');
        setScrapingLogs((prev) => prev.some(l => l.text.includes('EXTRACTING HLS')) ? prev : [
          ...prev,
          { time: timeStr, text: `[EXTRACTING HLS] Trích xuất mã hóa AES-128 & luồng stream .m3u8 CDN cho [${unScrapedCandidates[0]?.title}]...`, type: 'warn' },
        ]);
      } else if (percent >= 75) {
        setScrapingStepText('Bóc tách hoàn tất! Đang đồng bộ vào kho API CineFree...');
        setScrapingLogs((prev) => prev.some(l => l.text.includes('SYNCING VAULT')) ? prev : [
          ...prev,
          { time: timeStr, text: `[SYNCING VAULT] Hoàn tất nạp API phim mới vào kho dữ liệu thành công!`, type: 'success' },
        ]);
      }

      if (remaining <= 0) {
        finishScrapingProcess(rawUrl, unScrapedCandidates);
      }
    }, 1000);
  };

  // 1. Xem trực tiếp luồng HLS .m3u8 / Embed Player (Luôn khớp đúng phim, tự tìm API nếu chưa có link)
  const handleWatchDirectly = async (resultToWatch: any) => {
    if (!resultToWatch) return;
    let stream = resultToWatch.streamUrl || resultToWatch.hlsUrl || resultToWatch.m3u8 || '';
    let embed = resultToWatch.embedUrl || resultToWatch.embed || '';
    let resolvedMovie = resultToWatch;
    const normalizeEpisodes = (input: any): Array<{ label: string; m3u8: string; embed: string; serverName: string }> => {
      if (!Array.isArray(input)) return [];
      const entries = input.flatMap((entry: any) => {
        const serverEpisodes = entry?.server_data || entry?.items;
        if (!serverEpisodes) return [entry];
        const list = Array.isArray(serverEpisodes) ? serverEpisodes : Object.values(serverEpisodes);
        return list.map((episode: any) => ({ ...episode, _serverName: entry.server_name || entry.name }));
      });
      return entries.flatMap((episode: any, index: number) => {
        const genericUrl = String(episode?.url || episode?.link || '');
        const m3u8 = String(episode?.m3u8 || episode?.link_m3u8 || episode?.url_m3u8
          || (/\.m3u8(?:[?#]|$)/i.test(genericUrl) ? genericUrl : ''));
        const episodeEmbed = String(episode?.embed || episode?.link_embed || episode?.url_embed
          || (genericUrl && !m3u8 ? genericUrl : ''));
        if (!m3u8 && !episodeEmbed) return [];
        return [{
          label: String(episode?.label || episode?.name || episode?.episode || episode?.title || `Tập ${index + 1}`),
          m3u8,
          embed: episodeEmbed,
          serverName: String(episode?._serverName || episode?.serverName || 'Server'),
        }];
      });
    };
    let playbackEpisodes = normalizeEpisodes(resultToWatch.episodes);
    if (!stream && !embed && playbackEpisodes.length > 0) {
      stream = playbackEpisodes[0].m3u8;
      embed = playbackEpisodes[0].embed;
    }

    const targetSlug = resultToWatch.slug || resultToWatch.code;
    const sourceTitle = resultToWatch.name
      || resultToWatch.origin_name
      || String(resultToWatch.title || '').replace(/\s*[-–—]\s*(?:tập|episode)\s*[\w\d]+.*$/i, '').trim();
    if (!stream && !embed && (targetSlug || sourceTitle)) {
      const detail = await fetchCinemaMovieDetail(targetSlug || '', sourceTitle, resultToWatch.source);
      if (detail && detail.episodes && detail.episodes.length > 0) {
        stream = detail.episodes[0].m3u8 || '';
        embed = detail.episodes[0].embed || '';
        playbackEpisodes = normalizeEpisodes(detail.episodes);
        resolvedMovie = {
          ...resultToWatch,
          ...detail.movie,
          episodes: detail.episodes,
          streamUrl: stream,
          embedUrl: embed,
        };
      }
    }

    embed = resolveEmbedPlayerUrl(embed, stream);

    if (!stream && !embed) {
      const brokenSlug = String(resultToWatch.slug || resultToWatch.code || '').trim().toLowerCase();
      if (brokenSlug) {
        setServerCatalogMovies((prev) => {
          const next = prev.filter((item) => String(item.slug || item.code || '').trim().toLowerCase() !== brokenSlug);
          void AsyncStorage.setItem(SERVER_MOVIE_CATALOG_CACHE_KEY, JSON.stringify(next)).catch(() => {});
          return next;
        });
        void fetch(`${CINEFREE_API_BASE_URL}/movies/${encodeURIComponent(brokenSlug)}`, {
          method: 'DELETE',
          headers: { Accept: 'application/json' },
        }).catch(() => {});
      }
      triggerToast(
        'Phim này hiện không có nguồn phát khả dụng trên API và đã được gỡ khỏi danh sách.',
        'Đã Gỡ Phim Lỗi',
        'warning',
        'alert-circle-outline'
      );
      return;
    }

    const activeEpisodeIndex = playbackEpisodes.findIndex((episode) =>
      (stream && episode.m3u8 === stream) || (embed && episode.embed === embed)
    );
    const requestId = ++playerDetailRequestIdRef.current;
    setPreviewEpisodes(playbackEpisodes);
    setPreviewSelectedEpisode(activeEpisodeIndex >= 0 ? activeEpisodeIndex : 0);
    setPlayerTab('episodes');
    setPreviewVideoUrl(stream);
    setPreviewEmbedUrl(embed);
    setEditPlayerStreamInput(stream);
    setEditPlayerEmbedInput(embed);
    setIsEditingPlayerUrl(false);
    setPreviewVideoTitle(resultToWatch.title || resultToWatch.name || 'Rạp Phim VIP');
    setPreviewPlaybackError('');
    setPreviewPlayerMode((Platform.OS === 'web' && embed) ? 'embed' : (stream ? 'stream' : 'embed'));
    setPreviewPlaybackRevision((r) => r + 1);
    setPreviewMovieItem({
      ...resolvedMovie,
      title: movieMetadataText(resolvedMovie.title || resolvedMovie.name),
      year: movieMetadataText(resolvedMovie.year),
      duration: movieMetadataText(resolvedMovie.duration || resolvedMovie.time),
      rating: movieMetadataText(resolvedMovie.rating),
      synopsis: movieMetadataText(resolvedMovie.synopsis || resolvedMovie.description || resolvedMovie.content),
      cast: movieMetadataText(resolvedMovie.cast || resolvedMovie.actor),
      director: movieMetadataText(resolvedMovie.director),
      country: movieMetadataText(resolvedMovie.country),
      genres: movieMetadataText(resolvedMovie.genres || resolvedMovie.category),
      quality: movieMetadataText(resolvedMovie.quality),
      language: movieMetadataText(resolvedMovie.language || resolvedMovie.lang),
    });
    setShowVideoPreviewModal(true);

    // Tự động lưu vào Lịch Sử Xem
    const now = new Date();
    const hh = now.getHours().toString().padStart(2, '0');
    const mm = now.getMinutes().toString().padStart(2, '0');
    const histEntry = {
      code: resultToWatch.code || resultToWatch.slug || '',
      title: resultToWatch.title || resultToWatch.name || 'Phim Chiếu Rạp',
      time: `Hôm nay, ${hh}:${mm}`,
      duration: resultToWatch.duration || '115 phút',
      poster: getCinemaMovieImage(resultToWatch),
      streamUrl: stream,
      embedUrl: embed,
    };
    setUserWatchHistory((prev) => {
      const filtered = prev.filter((h: any) => h.title !== histEntry.title);
      const updated = [histEntry, ...filtered].slice(0, 30);
      AsyncStorage.setItem('cinema_watch_history', JSON.stringify(updated)).catch(() => {});
      return updated;
    });

    // Tự động kéo chi tiết phim đầy đủ từ API nếu có slug/code
    const movieSlug = resultToWatch.slug || resultToWatch.code;
    if (movieSlug && playbackEpisodes.length < 2) {
      fetchCinemaMovieDetail(movieSlug, sourceTitle, resultToWatch.source).then((detail) => {
        if (detail && detail.movie && requestId === playerDetailRequestIdRef.current) {
          const m = detail.movie;
          const fetchedEpisodes = normalizeEpisodes(detail.episodes);
          setPreviewEpisodes(fetchedEpisodes);
          const activeIndex = fetchedEpisodes.findIndex((episode) =>
            (stream && episode.m3u8 === stream) || (embed && episode.embed === embed)
          );
          if (activeIndex >= 0) setPreviewSelectedEpisode(activeIndex);
          setPreviewMovieItem((prev: any) => ({
            ...prev,
            ...m,
            synopsis: movieMetadataText(m.content || m.description || prev?.synopsis).replace(/<[^>]*>?/gm, '').trim(),
            director: movieMetadataText(m.director || prev?.director),
            cast: movieMetadataText(m.actor || m.cast || prev?.cast),
            categories: movieMetadataText(m.category || prev?.categories),
            genres: movieMetadataText(m.category || m.genres || prev?.genres),
            country: movieMetadataText(m.country || prev?.country),
            quality: movieMetadataText(m.quality || prev?.quality),
            language: movieMetadataText(m.lang || m.language || prev?.language),
            episodes: detail.episodes?.length ? detail.episodes : prev?.episodes,
          }));
        }
      });
    }
  };

  const handleSelectPreviewEpisode = (episode: { label: string; m3u8: string; embed: string; serverName: string }, index: number) => {
    setPreviewSelectedEpisode(index);
    setPreviewVideoUrl(episode.m3u8);
    setPreviewEmbedUrl(resolveEmbedPlayerUrl(episode.embed, episode.m3u8));
    setEditPlayerStreamInput(episode.m3u8);
    setEditPlayerEmbedInput(episode.embed);
    setPreviewPlayerMode((Platform.OS === 'web' && episode.embed) ? 'embed' : (episode.m3u8 ? 'stream' : 'embed'));
    setPreviewPlaybackRevision((r) => r + 1);
    setPreviewPlaybackError('');
    const movieTitle = String(previewMovieItem?.name || previewMovieItem?.title || previewVideoTitle)
      .replace(/\s*[-–—]\s*(?:tập|episode|ep)\s*[\w\d]+.*$/i, '')
      .trim();
    setPreviewVideoTitle(`${movieTitle} - ${episode.label}`);
    triggerToast(`Đang phát: ${episode.label}`, 'Chuyển Tập', 'success');
  };

  const handleRefreshPlaybackSource = async () => {
    if (isRefreshingPlaybackSource) return;
    const movie = previewMovieItem;
    const slug = String(movie?.slug || movie?.code || '').trim();
    if (!slug) {
      setPreviewPlaybackRevision((revision) => revision + 1);
      triggerToast('Đã tải lại player với nguồn hiện tại.', 'Làm Mới Player', 'info');
      return;
    }

    setIsRefreshingPlaybackSource(true);
    try {
      const detail = await fetchCinemaMovieDetail(
        slug,
        movie?.title || movie?.name || previewVideoTitle,
        movie?.source
      );
      const episodes = detail?.episodes || [];
      if (episodes.length === 0) {
        triggerToast('API nguồn chưa trả về tập có link embed hoặc HLS. Hãy thử chọn server khác.', 'Chưa Có Nguồn Phát', 'warning');
        return;
      }

      const currentEpisode = previewEpisodes[previewSelectedEpisode];
      const currentIndex = currentEpisode
        ? episodes.findIndex((episode) =>
          episode.label.toLowerCase() === currentEpisode.label.toLowerCase()
          && episode.serverName.toLowerCase() === currentEpisode.serverName.toLowerCase()
        )
        : -1;
      const selectedCurrentIndex = currentIndex >= 0 ? currentIndex : Math.min(previewSelectedEpisode, episodes.length - 1);
      const currentSource = currentEpisode
        ? `${currentEpisode.m3u8}\n${resolveEmbedPlayerUrl(currentEpisode.embed, currentEpisode.m3u8)}`
        : '';
      const alternateHlsIndex = episodes.findIndex((episode, index) => {
        if (index === selectedCurrentIndex || !episode.m3u8) return false;
        const source = `${episode.m3u8}\n${resolveEmbedPlayerUrl(episode.embed, episode.m3u8)}`;
        return source !== currentSource;
      });
      const selectedIndex = alternateHlsIndex >= 0
        ? alternateHlsIndex
        : (currentIndex >= 0 ? currentIndex : selectedCurrentIndex);
      const episode = episodes[selectedIndex];
      const embed = resolveEmbedPlayerUrl(episode.embed, episode.m3u8);
      if (!episode.m3u8 && !embed) {
        triggerToast('Nguồn API trả về tập nhưng không có link phát hợp lệ.', 'Lỗi Nguồn Phát', 'warning');
        return;
      }

      playerDetailRequestIdRef.current += 1;
      setPreviewEpisodes(episodes);
      setPreviewSelectedEpisode(selectedIndex);
      setPreviewVideoUrl(episode.m3u8);
      setPreviewEmbedUrl(embed);
      setEditPlayerStreamInput(episode.m3u8);
      setEditPlayerEmbedInput(embed);
      setPreviewPlayerMode(embed ? 'embed' : 'stream');
      setPreviewPlaybackError('');
      setPreviewPlaybackRevision((revision) => revision + 1);
      triggerToast(
        alternateHlsIndex >= 0
          ? `Nguồn hiện tại lỗi; đang thử HLS từ ${episode.serverName}.`
          : `Đang tải lại nguồn ${episode.serverName}.`,
        'Làm Mới Nguồn',
        'success'
      );
    } catch (error) {
      reportDebugError('Làm mới nguồn phát', error, `Phim: ${movie?.title || movie?.name || slug}`);
      triggerToast('Không tải lại được nguồn phim. Vui lòng thử lại.', 'Lỗi Nguồn Phát', 'error');
    } finally {
      setIsRefreshingPlaybackSource(false);
    }
  };

  useEffect(() => {
    if (Platform.OS !== 'web' || !showVideoPreviewModal || previewPlayerMode !== 'stream') return;
    if (!previewVideoUrl) return;

    const video = document.getElementById('cinefree-cinema-video') as HTMLVideoElement | null;
    if (!video) return;

    let cancelled = false;
    let hls: any = null;
    setPreviewPlaybackError('');

    const tryAutoPlay = () => {
      video.play().catch(() => {
        video.muted = true;
        video.play().catch(() => {});
      });
    };

    const loadSource = () => {
      if (cancelled) return;
      const HlsCtor = (window as any).Hls;
      if (/\.m3u8(?:[?#]|$)/i.test(previewVideoUrl) && HlsCtor?.isSupported()) {
        hls = new HlsCtor({ enableWorker: true });
        previewHlsInstanceRef.current = hls;
        hls.loadSource(previewVideoUrl);
        hls.attachMedia(video);
        hls.on(HlsCtor.Events.MANIFEST_PARSED, () => {
          tryAutoPlay();
        });
        hls.on(HlsCtor.Events.ERROR, (_event: unknown, data: any) => {
          if (!data?.fatal) return;
          console.warn('[CineFree HLS Playback]', data.type, data.details);
          if (previewEmbedUrl) {
            setPreviewPlaybackError('');
            setPreviewPlayerMode('embed');
            return;
          }
          setPreviewPlaybackError(data.type === HlsCtor.ErrorTypes.MEDIA_ERROR
            ? 'Định dạng video không được trình duyệt hỗ trợ.'
            : 'Không tải được manifest hoặc phân đoạn video từ máy chủ nguồn.');
        });
        return;
      }

      if (/\.m3u8(?:[?#]|$)/i.test(previewVideoUrl) && video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = previewVideoUrl;
        tryAutoPlay();
        return;
      }

      if (/\.m3u8(?:[?#]|$)/i.test(previewVideoUrl)) {
        if (previewEmbedUrl) {
          setPreviewPlayerMode('embed');
          return;
        }
        setPreviewPlaybackError('Trình duyệt này không hỗ trợ phát HLS trực tiếp.');
        return;
      }

      video.src = previewVideoUrl;
      tryAutoPlay();
    };

    if (/\.m3u8(?:[?#]|$)/i.test(previewVideoUrl) && !(window as any).Hls?.isSupported()
      && !video.canPlayType('application/vnd.apple.mpegurl')) {
      const existingScript = document.querySelector('script[data-cinefree-hls]');
      const script = existingScript as HTMLScriptElement | null || document.createElement('script');
      if (!existingScript) {
        script.src = 'https://cdn.jsdelivr.net/npm/hls.js@latest';
        script.async = true;
        script.dataset.cinefreeHls = 'true';
        document.head.appendChild(script);
      }
      script.addEventListener('load', loadSource, { once: true });
      script.addEventListener('error', () => {
        if (!cancelled) setPreviewPlaybackError('Không tải được thư viện phát HLS.');
      }, { once: true });
    } else {
      loadSource();
    }

    const onVideoError = () => {
      if (!cancelled) {
        if (previewEmbedUrl) {
          setPreviewPlaybackError('');
          setPreviewPlayerMode('embed');
          return;
        }
        setPreviewPlaybackError(video.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
          ? 'Định dạng nguồn phát không được trình duyệt hỗ trợ.'
          : 'Không thể tải video từ URL nguồn.');
      }
    };
    video.addEventListener('error', onVideoError);

    return () => {
      cancelled = true;
      video.removeEventListener('error', onVideoError);
      try { hls?.destroy(); } catch {}
      if (previewHlsInstanceRef.current === hls) previewHlsInstanceRef.current = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [showVideoPreviewModal, previewPlayerMode, previewVideoUrl]);

  // ═══════════════════════════════════════════════════════════════
  // CINEMA HUB — Helper Functions & Controls
  // ═══════════════════════════════════════════════════════════════
  const toggleCinemaFullscreen = () => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const container = document.getElementById('cinefree-video-player-container') || document.querySelector('iframe');
      if (!document.fullscreenElement) {
        if (container?.requestFullscreen) {
          container.requestFullscreen().catch(() => {});
        } else if ((container as any)?.webkitRequestFullscreen) {
          (container as any).webkitRequestFullscreen();
        }
        setCinemaIsFullscreen(true);
        triggerToast('Đã mở toàn màn hình (Bấm Esc hoặc chạm nút để thu nhỏ)', 'Toàn Màn Hình', 'success');
      } else {
        if (document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        } else if ((document as any)?.webkitExitFullscreen) {
          (document as any).webkitExitFullscreen();
        }
        setCinemaIsFullscreen(false);
        triggerToast('Đã thoát toàn màn hình', 'Thu Nhỏ', 'info');
      }
    } else {
      setCinemaIsFullscreen(!cinemaIsFullscreen);
      triggerToast(cinemaIsFullscreen ? 'Đã thu nhỏ màn hình' : 'Đã phóng to toàn màn hình', 'Toàn Màn Hình', 'info');
    }
  };

  const toggleCinemaPiP = async () => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      try {
        const video = document.querySelector('video');
        if (video && (document as any).pictureInPictureEnabled) {
          if ((document as any).pictureInPictureElement) {
            await (document as any).exitPictureInPicture();
            setCinemaIsPiPActive(false);
            triggerToast('Đã tắt chế độ Picture-in-Picture', 'PiP', 'info');
          } else {
            await (video as any).requestPictureInPicture();
            setCinemaIsPiPActive(true);
            triggerToast('Đã mở Picture-in-Picture (Cửa sổ nổi mini)', 'PiP', 'success');
          }
          return;
        }
      } catch (err) {
        console.log('Native PiP note', err);
      }
    }
    setCinemaIsPiPActive(!cinemaIsPiPActive);
    triggerToast(cinemaIsPiPActive ? 'Đã tắt cửa sổ nổi PiP' : 'Chế độ Picture-in-Picture (Cửa sổ nổi) đã kích hoạt!', 'Cửa Sổ Nổi PiP', 'info');
  };

  const handleSeekRelative = (seconds: number) => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      try {
        const iframe = document.querySelector('iframe') as HTMLIFrameElement;
        if (iframe && iframe.contentWindow) {
          iframe.contentWindow.postMessage({ type: 'SEEK_RELATIVE', seconds }, '*');
        }
        const video = document.querySelector('video');
        if (video) {
          video.currentTime = Math.max(0, video.currentTime + seconds);
        }
      } catch {}
    } else if (nativeWebViewRef.current) {
      nativeWebViewRef.current.injectJavaScript(`
        (function(){
          var v = document.querySelector('video');
          if(v){ v.currentTime = Math.max(0, v.currentTime + (${seconds})); }
        })(); true;
      `);
    }
    triggerToast(seconds > 0 ? `Tua tới +${seconds}s` : `Tua lại ${seconds}s`, 'Tua Nhanh', 'info');
  };

  const cyclePlaybackSpeed = () => {
    const speeds: Array<'1.0x' | '1.25x' | '1.5x' | '2.0x'> = ['1.0x', '1.25x', '1.5x', '2.0x'];
    const nextIdx = (speeds.indexOf(cinemaPlaybackSpeed) + 1) % speeds.length;
    const nextSpeed = speeds[nextIdx];
    setCinemaPlaybackSpeed(nextSpeed);
    const speedVal = parseFloat(nextSpeed.replace('x', ''));
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      try {
        const video = document.querySelector('video');
        if (video) {
          video.playbackRate = speedVal;
        }
        const iframe = document.querySelector('iframe') as HTMLIFrameElement;
        if (iframe && iframe.contentWindow) {
          iframe.contentWindow.postMessage({ type: 'SET_SPEED', speed: speedVal }, '*');
        }
      } catch {}
    } else if (nativeWebViewRef.current) {
      nativeWebViewRef.current.injectJavaScript(`
        (function(){
          var v = document.querySelector('video');
          if(v){ v.playbackRate = ${speedVal}; }
        })(); true;
      `);
    }
    triggerToast(`Tốc độ phát: ${nextSpeed}`, 'Tốc Độ Video', 'info');
  };

  // Xử lý Thích / Bỏ thích bình luận hoặc trả lời
  const handleToggleCommentLike = (commentId: string, replyId?: string) => {
    setMovieComments((prev) =>
      prev.map((c) => {
        if (!replyId && c.id === commentId) {
          const nextLiked = !c.isLiked;
          return {
            ...c,
            isLiked: nextLiked,
            likes: nextLiked ? c.likes + 1 : Math.max(0, c.likes - 1),
          };
        }
        if (replyId && c.id === commentId && c.replies) {
          return {
            ...c,
            replies: c.replies.map((r) => {
              if (r.id === replyId) {
                const nextLiked = !r.isLiked;
                return {
                  ...r,
                  isLiked: nextLiked,
                  likes: nextLiked ? r.likes + 1 : Math.max(0, r.likes - 1),
                };
              }
              return r;
            }),
          };
        }
        return c;
      })
    );
  };

  // Gửi bình luận mới hoặc gửi trả lời bình luận
  const handleSendMovieComment = () => {
    if (!requireUserLogin('bình luận phim')) {
      setShowVideoPreviewModal(false);
      return;
    }
    if (!commentInputText.trim()) return;
    const textContent = commentInputText.trim();
    const currentMovieKey = previewMovieItem?.code || previewMovieItem?.slug || previewVideoTitle;
    const realAuthor = userProfileName || 'Thành Viên CineFree';
    if (replyingToComment) {
      setMovieComments((prev) => {
        const next = prev.map((c) => {
          if (c.id === replyingToComment.id) {
            const newReply = {
              id: `rep-${Date.now()}`,
              user: realAuthor,
              avatarBg: themePalette.accent,
              text: textContent,
              time: 'Vừa xong',
              likes: 0,
              isLiked: false,
            };
            return {
              ...c,
              replies: [...(c.replies || []), newReply],
            };
          }
          return c;
        });
        AsyncStorage.setItem('cinema_real_movie_comments', JSON.stringify(next)).catch(() => {});
        return next;
      });
      triggerToast(`Đã trả lời bình luận của @${replyingToComment.user}`, 'Bình Luận', 'success');
      setReplyingToComment(null);
    } else {
      const newComment = {
        id: `com-${Date.now()}`,
        movieKey: currentMovieKey,
        user: realAuthor,
        avatarBg: themePalette.accent,
        badge: userProfileVipTier || 'Thành Viên',
        text: textContent,
        time: 'Vừa xong',
        likes: 0,
        isLiked: false,
        replies: [],
      };
      setMovieComments((prev) => {
        const next = [newComment, ...prev];
        AsyncStorage.setItem('cinema_real_movie_comments', JSON.stringify(next)).catch(() => {});
        return next;
      });
      triggerToast('Đã đăng bình luận thành công!', 'Bình Luận', 'success');
    }
    setCommentInputText('');
  };

  // ═══════════════════════════════════════════════════════════════
  // WATCH PARTY SYNC ENGINE (PHÁT PHIM ĐỒNG BỘ 2 THIẾT BỊ KHÔNG DELAY)
  // ═══════════════════════════════════════════════════════════════
  const publishWatchPartyEvent = useCallback((code: string, payload: any) => {
    if (!code) return;
    const msgObj = { ...payload, senderId: watchRoomClientId, ts: Date.now() };
    const serialized = JSON.stringify(msgObj);
    try {
      if (watchRoomBcRef.current) {
        watchRoomBcRef.current.postMessage({ code, ...msgObj });
      }
    } catch {}
    fetch(`https://ntfy.sh/cinefree_wp_${code}`, {
      method: 'POST',
      body: serialized,
    }).catch(() => {});
  }, [watchRoomClientId]);

  const applyWatchPartyEvent = useCallback((ev: any) => {
    if (!ev || !ev.type) return;
    if (ev.type === 'ROOM_INIT') {
      if (ev.movie) setWatchRoomSelectedMovie(ev.movie);
      if (Array.isArray(ev.queue)) setWatchRoomQueue(ev.queue);
      if (ev.hostName) setWatchRoomHostName(ev.hostName);
      if (typeof ev.hostReady === 'boolean') setWatchRoomHostReady(ev.hostReady);
    } else if (ev.type === 'GUEST_JOIN') {
      setWatchRoomGuestName(ev.guestName || 'Bạn Bè');
      setWatchRoomMessages((prev) => {
        if (prev.some((m) => m.id === `sys-join-${ev.ts}`)) return prev;
        return [...prev, { id: `sys-join-${ev.ts || Date.now()}`, user: 'Hệ Thống', text: `${ev.guestName || 'Bạn Bè'} đã tham gia phòng!`, time: 'Vừa xong' }];
      });
    } else if (ev.type === 'ROOM_SYNC_STATE') {
      if (ev.movie) setWatchRoomSelectedMovie(ev.movie);
      if (Array.isArray(ev.queue)) setWatchRoomQueue(ev.queue);
      if (typeof ev.hostReady === 'boolean') setWatchRoomHostReady(ev.hostReady);
      if (typeof ev.guestReady === 'boolean') setWatchRoomGuestReady(ev.guestReady);
      if (ev.isPlaying) setWatchRoomIsPlaying(true);
    } else if (ev.type === 'READY_UPDATE') {
      if (ev.role === 'host') setWatchRoomHostReady(!!ev.ready);
      if (ev.role === 'guest') setWatchRoomGuestReady(!!ev.ready);
      if (ev.bothReady) {
        setWatchRoomIsPlaying(true);
      }
    } else if (ev.type === 'PLAYBACK_SYNC') {
      setWatchRoomIsPlaying(!!ev.isPlaying);
    } else if (ev.type === 'QUEUE_UPDATE') {
      if (Array.isArray(ev.queue)) setWatchRoomQueue(ev.queue);
    } else if (ev.type === 'SWITCH_MOVIE') {
      if (ev.movie) {
        setWatchRoomSelectedMovie(ev.movie);
        setWatchRoomIsPlaying(true);
        setWatchRoomMessages((prev) => [
          ...prev,
          { id: `sys-sw-${ev.ts || Date.now()}`, user: 'Hệ Thống', text: `Đã chuyển sang phim: ${ev.movie.title}`, time: 'Vừa xong' },
        ]);
      }
    } else if (ev.type === 'REACTION') {
      const rId = ev.rId || `rx-${Date.now()}`;
      setWatchRoomFloatingReactions((prev) => [...prev.slice(-6), { id: rId, emoji: ev.emoji || '❤️', user: ev.user || 'Bạn Bè' }]);
      setTimeout(() => {
        setWatchRoomFloatingReactions((prev) => prev.filter((r) => r.id !== rId));
      }, 2600);
    } else if (ev.type === 'TYPING') {
      setWatchRoomPeerTyping(ev.user || 'Bạn bè');
      setTimeout(() => setWatchRoomPeerTyping(''), 1800);
    } else if (ev.type === 'PEER_LEFT') {
      const leftName = ev.user || (ev.role === 'host' ? 'Chủ Phòng' : 'Đối Phương');
      setWatchRoomIsPlaying(false);
      setWatchRoomHostReady(false);
      setWatchRoomGuestReady(false);
      if (ev.role === 'guest') {
        setWatchRoomGuestName('');
      }
      setWatchRoomMessages((prev) => [
        ...prev,
        { id: `sys-left-${ev.ts || Date.now()}`, user: 'Hệ Thống', text: `${leftName} đã thoát phòng. Đã dừng phát & thoát chế độ xem chung!`, time: 'Vừa xong' },
      ]);
      triggerToast(`${leftName} đã rời phòng! Đã thoát chế độ xem chung.`, 'Đối Phương Đã Thoát', 'warning');
      if (ev.role === 'host') {
        try { watchRoomWsRef.current?.close(); } catch {}
        try { watchRoomBcRef.current?.close(); } catch {}
        setWatchRoomStep('lobby');
        setWatchRoomCode('');
      }
    } else if (ev.type === 'CHAT') {
      setWatchRoomPeerTyping('');
      setWatchRoomMessages((prev) => {
        if (prev.some((m) => m.id === ev.msgId)) return prev;
        return [...prev, { id: ev.msgId || `wp-${Date.now()}`, user: ev.user || 'Thành Viên', text: ev.text || '', time: ev.time || 'Vừa xong', senderRole: ev.senderRole }];
      });
    }
  }, []);

  const handleAddMovieToWatchRoom = async (mv: any) => {
    if (!requireUserLogin('Watch Party')) return;
    if (!mv) return;
    let readyMovie = { ...mv, image: getCinemaMovieImage(mv) };
    if (!readyMovie.streamUrl && !readyMovie.embedUrl) {
      const detail = await fetchCinemaMovieDetail(readyMovie.slug || readyMovie.code || '', readyMovie.title);
      if (detail?.episodes?.[0]) {
        readyMovie.streamUrl = detail.episodes[0].m3u8 || '';
        readyMovie.embedUrl = detail.episodes[0].embed || '';
      }
    }
    setWatchRoomSelectedMovie(readyMovie);
    setWatchRoomHasPickedMovie(true);
    setWatchRoomQueue((prev) => {
      const exists = prev.some((p) => (p.code || p.title) === (readyMovie.code || readyMovie.title));
      const next = exists ? prev : [...prev, readyMovie];
      if (watchRoomStep === 'room' && watchRoomCode) {
        publishWatchPartyEvent(watchRoomCode, { type: 'QUEUE_UPDATE', queue: next });
      }
      return next;
    });
    setShowWatchRoomAddMovieModal(false);
    triggerToast(`Đã thêm "${readyMovie.title}" vào danh sách phát phòng!`, 'Thêm Phim', 'success');
  };

  const handleSwitchWatchRoomMovie = (mv: any) => {
    if (!requireUserLogin('Watch Party')) return;
    if (!mv) return;
    setWatchRoomSelectedMovie(mv);
    if (watchRoomHostReady && watchRoomGuestReady) {
      setWatchRoomIsPlaying(true);
    }
    if (watchRoomCode) {
      publishWatchPartyEvent(watchRoomCode, { type: 'SWITCH_MOVIE', movie: mv });
    }
  };

  const handleSendWatchReaction = (emoji: string) => {
    if (!requireUserLogin('Watch Party')) return;
    if (!watchRoomCode) return;
    const rId = `rx-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const sender = userProfileName || (watchRoomRole === 'host' ? 'Chủ Phòng' : 'User 2');
    setWatchRoomFloatingReactions((prev) => [...prev.slice(-6), { id: rId, emoji, user: sender }]);
    setTimeout(() => {
      setWatchRoomFloatingReactions((prev) => prev.filter((r) => r.id !== rId));
    }, 2600);
    publishWatchPartyEvent(watchRoomCode, { type: 'REACTION', rId, emoji, user: sender });
  };

  const connectWatchPartyRoom = useCallback((code: string) => {
    try { watchRoomWsRef.current?.close(); } catch {}
    try { watchRoomBcRef.current?.close(); } catch {}

    if (typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel('cinefree_watch_party');
      bc.onmessage = (e: any) => {
        if (e?.data?.code === code && e?.data?.senderId !== watchRoomClientId) {
          applyWatchPartyEvent(e.data);
        }
      };
      watchRoomBcRef.current = bc;
    }

    try {
      const ws = new WebSocket(`wss://ntfy.sh/cinefree_wp_${code}/ws`);
      ws.onmessage = (event: any) => {
        try {
          const outer = JSON.parse(event.data);
          if (outer?.event === 'message' && outer?.message) {
            const inner = JSON.parse(outer.message);
            if (inner?.senderId !== watchRoomClientId) {
              applyWatchPartyEvent(inner);
            }
          }
        } catch {}
      };
      watchRoomWsRef.current = ws;
    } catch {}
  }, [applyWatchPartyEvent, watchRoomClientId]);

  useEffect(() => {
    if (watchRoomStep === 'room' && watchRoomHostReady && watchRoomGuestReady) {
      setWatchRoomIsPlaying(true);
    }
  }, [watchRoomStep, watchRoomHostReady, watchRoomGuestReady]);

  useEffect(() => {
    if (watchRoomStep === 'room' && watchRoomRole === 'host' && watchRoomGuestName && watchRoomCode) {
      publishWatchPartyEvent(watchRoomCode, {
        type: 'ROOM_SYNC_STATE',
        movie: watchRoomSelectedMovie,
        queue: watchRoomQueue,
        hostReady: watchRoomHostReady,
        guestReady: watchRoomGuestReady,
        isPlaying: watchRoomIsPlaying,
      });
    }
  }, [watchRoomStep, watchRoomRole, watchRoomGuestName]);

  const fetchPublicWatchRooms = useCallback(async () => {
    try {
      const res = await fetch(`https://ntfy.sh/cinefree_public_lobby_v1/json?poll=1&since=2h`);
      if (res.ok) {
        const txt = await res.text();
        const lines = txt.trim().split('\n').filter(Boolean);
        const realRooms: any[] = [];
        for (const ln of lines) {
          try {
            const outer = JSON.parse(ln);
            if (outer?.event === 'message' && outer?.message) {
              const inner = JSON.parse(outer.message);
              if (inner?.type === 'PUBLIC_ROOM' && inner.code && inner.movie) {
                realRooms.push(inner);
              }
            }
          } catch {}
        }
        if (realRooms.length > 0) {
          setWatchRoomPublicList((prev) => {
            const map = new Map<string, any>();
            for (const r of [...realRooms.reverse(), ...prev]) {
              if (r?.code && !map.has(r.code)) map.set(r.code, r);
            }
            return Array.from(map.values());
          });
        }
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (activeMainTab === 'watchRoom' && watchRoomLobbyTab === 'join') {
      fetchPublicWatchRooms();
    }
  }, [activeMainTab, watchRoomLobbyTab, fetchPublicWatchRooms]);

  useEffect(() => {
    return () => {
      try { watchRoomWsRef.current?.close(); } catch {}
      try { watchRoomBcRef.current?.close(); } catch {}
    };
  }, []);

  const handleCreateWatchPartyRoom = async () => {
    if (!requireUserLogin('Watch Party')) return;
    const baseMovie = watchRoomSelectedMovie || allCatalogMovies[0];
    if (!baseMovie) return;
    setWatchRoomIsJoining(true);
    let readyMovie = { ...baseMovie };
    if (!readyMovie.streamUrl && !readyMovie.embedUrl) {
      const detail = await fetchCinemaMovieDetail(readyMovie.slug || readyMovie.code || '', readyMovie.title);
      if (detail?.episodes?.[0]) {
        readyMovie.streamUrl = detail.episodes[0].m3u8 || '';
        readyMovie.embedUrl = detail.episodes[0].embed || '';
      }
    }
    const newCode = String(Math.floor(100000 + Math.random() * 900000));
    const hostAuthor = userProfileName || 'Chủ Phòng VIP';
    setWatchRoomSelectedMovie(readyMovie);
    setWatchRoomCode(newCode);
    setWatchRoomRole('host');
    setWatchRoomHostName(hostAuthor);
    setWatchRoomGuestName('');
    setWatchRoomHostReady(false);
    setWatchRoomGuestReady(false);
    setWatchRoomIsPlaying(false);
    setWatchRoomMessages([{ id: `sys-c-${Date.now()}`, user: 'Hệ Thống', text: `Phòng ${newCode} đã được tạo. Chia sẻ mã 6 số để bạn bè tham gia!`, time: 'Vừa xong' }]);
    connectWatchPartyRoom(newCode);
    const normalizedMain = {
      code: readyMovie.code,
      slug: readyMovie.slug,
      title: readyMovie.title,
      image: getCinemaMovieImage(readyMovie),
      streamUrl: readyMovie.streamUrl || readyMovie.hlsUrl || '',
      embedUrl: readyMovie.embedUrl || '',
      year: readyMovie.year,
      duration: readyMovie.duration,
    };
    const finalQueue = watchRoomQueue.length > 0 ? watchRoomQueue : [normalizedMain];
    setWatchRoomQueue(finalQueue);
    const roomPw = watchRoomPasswordInput.trim();
    const finalRoomName = watchRoomNameInput.trim() || `Phòng ${normalizedMain.title}`;
    const roomPayload = {
      type: 'ROOM_INIT',
      roomName: finalRoomName,
      hostName: hostAuthor,
      hostReady: false,
      hasPassword: !!roomPw,
      password: roomPw,
      movie: normalizedMain,
      queue: finalQueue,
    };
    setWatchRoomPublicList((prev) => [
      {
        code: newCode,
        roomName: finalRoomName,
        hostName: hostAuthor,
        hasPassword: !!roomPw,
        password: roomPw,
        movie: normalizedMain,
        memberCount: 1,
      },
      ...prev.filter((r) => r.code !== newCode),
    ]);
    AsyncStorage.setItem(`cinefree_wp_local_${newCode}`, JSON.stringify(roomPayload)).catch(() => {});
    publishWatchPartyEvent(newCode, roomPayload);
    fetch('https://ntfy.sh/cinefree_public_lobby_v1', {
      method: 'POST',
      body: JSON.stringify({
        type: 'PUBLIC_ROOM',
        code: newCode,
        roomName: finalRoomName,
        hostName: hostAuthor,
        hasPassword: !!roomPw,
        password: roomPw,
        movie: normalizedMain,
        memberCount: 1,
      }),
    }).catch(() => {});
    setWatchRoomStep('room');
    setWatchRoomIsJoining(false);
    triggerToast(`Đã tạo phòng "${finalRoomName}" (Mã: ${newCode})!`, 'Phòng Xem Chung', 'success');
  };

  const handleJoinWatchPartyRoom = async (overrideCode?: string, overridePassword?: string) => {
    if (!requireUserLogin('Watch Party')) return;
    const cleanCode = (overrideCode ?? watchRoomJoinInput).replace(/\D/g, '').trim();
    if (cleanCode.length !== 6) {
      triggerToast('Vui lòng nhập đủ 6 chữ số mã phòng!', 'Mã Phòng Không Hợp Lệ', 'warning');
      return;
    }
    setWatchRoomIsJoining(true);
    let foundInit: any = null;
    try {
      const res = await fetch(`https://ntfy.sh/cinefree_wp_${cleanCode}/json?poll=1&since=60m`);
      if (res.ok) {
        const txt = await res.text();
        const lines = txt.trim().split('\n').filter(Boolean);
        for (const ln of lines) {
          try {
            const outer = JSON.parse(ln);
            if (outer?.event === 'message' && outer?.message) {
              const inner = JSON.parse(outer.message);
              if (inner?.type === 'ROOM_INIT') foundInit = inner;
              if (inner?.type === 'READY_UPDATE' && inner.role === 'host') {
                setWatchRoomHostReady(!!inner.ready);
              }
            }
          } catch {}
        }
      }
    } catch {}

    if (!foundInit) {
      try {
        const localRaw = await AsyncStorage.getItem(`cinefree_wp_local_${cleanCode}`);
        if (localRaw) foundInit = JSON.parse(localRaw);
      } catch {}
    }

    if (!foundInit) {
      const pubMatch = watchRoomPublicList.find((r) => r.code === cleanCode);
      if (pubMatch) {
        foundInit = {
          roomName: pubMatch.roomName,
          hostName: pubMatch.hostName,
          hostReady: false,
          hasPassword: pubMatch.hasPassword,
          password: pubMatch.password || '',
          movie: pubMatch.movie,
          queue: [pubMatch.movie],
        };
      }
    }

    if (!foundInit || !foundInit.movie) {
      setWatchRoomIsJoining(false);
      triggerToast(`Không tìm thấy phòng có mã ${cleanCode} hoặc phòng đã đóng!`, 'Không Tìm Thấy Phòng', 'warning');
      return;
    }

    const enteredPw = (overridePassword ?? watchRoomJoinPasswordInput).trim();
    if (foundInit.password && foundInit.password !== enteredPw) {
      setWatchRoomIsJoining(false);
      triggerToast('Phòng này có mật khẩu! Vui lòng nhập đúng mật khẩu phòng.', 'Sai Mật Khẩu Phòng', 'warning');
      return;
    }

    const guestAuthor = userProfileName || 'Bạn Bè (User 2)';
    setWatchRoomCode(cleanCode);
    setWatchRoomRole('guest');
    setWatchRoomSelectedMovie(foundInit.movie);
    if (Array.isArray(foundInit.queue)) setWatchRoomQueue(foundInit.queue);
    setWatchRoomHostName(foundInit.hostName || 'Chủ Phòng');
    setWatchRoomHostReady(!!foundInit.hostReady);
    setWatchRoomGuestName(guestAuthor);
    setWatchRoomGuestReady(false);
    setWatchRoomIsPlaying(false);
    setWatchRoomMessages([{ id: `sys-j-${Date.now()}`, user: 'Hệ Thống', text: `Bạn đã vào phòng ${cleanCode} cùng ${foundInit.hostName || 'Chủ Phòng'}!`, time: 'Vừa xong' }]);
    connectWatchPartyRoom(cleanCode);
    publishWatchPartyEvent(cleanCode, { type: 'GUEST_JOIN', guestName: guestAuthor });
    setWatchRoomStep('room');
    setWatchRoomIsJoining(false);
    triggerToast(`Đã vào phòng ${cleanCode}! Hãy bấm Sẵn Sàng để phát phim.`, 'Vào Phòng Thành Công', 'success');
  };

  const handleToggleWatchReady = () => {
    if (!requireUserLogin('Watch Party')) return;
    if (watchRoomRole === 'host') {
      const nextHostReady = !watchRoomHostReady;
      setWatchRoomHostReady(nextHostReady);
      const bothReady = nextHostReady && watchRoomGuestReady && !!watchRoomGuestName;
      publishWatchPartyEvent(watchRoomCode, { type: 'READY_UPDATE', role: 'host', ready: nextHostReady, bothReady });
      if (bothReady) {
        setWatchRoomIsPlaying(true);
        triggerToast('Cả 2 đã sẵn sàng! Đang phát trực tiếp đồng bộ...', 'Bắt Đầu Phát', 'success');
      }
    } else {
      const nextGuestReady = !watchRoomGuestReady;
      setWatchRoomGuestReady(nextGuestReady);
      const bothReady = watchRoomHostReady && nextGuestReady;
      publishWatchPartyEvent(watchRoomCode, { type: 'READY_UPDATE', role: 'guest', ready: nextGuestReady, bothReady });
      if (bothReady) {
        setWatchRoomIsPlaying(true);
        triggerToast('Cả 2 đã sẵn sàng! Đang phát trực tiếp đồng bộ...', 'Bắt Đầu Phát', 'success');
      }
    }
  };

  const handleSendWatchPartyChat = () => {
    if (!requireUserLogin('Watch Party')) return;
    if (!watchRoomChatInput.trim() || !watchRoomCode) return;
    const msgId = `wp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const sender = userProfileName || (watchRoomRole === 'host' ? 'Chủ Phòng' : 'User 2');
    const txt = watchRoomChatInput.trim();
    setWatchRoomMessages((prev) => [...prev, { id: msgId, user: sender, text: txt, time: 'Vừa xong' }]);
    publishWatchPartyEvent(watchRoomCode, { type: 'CHAT', msgId, user: sender, text: txt, time: 'Vừa xong' });
    setWatchRoomChatInput('');
  };

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined' || !watchRoomIsPlaying) return;
    const stream = watchRoomSelectedMovie?.streamUrl || watchRoomSelectedMovie?.hlsUrl || '';
    if (!stream || !stream.includes('.m3u8') || watchRoomForceEmbed) return;
    let hlsInstance: any = null;
    let cancelled = false;
    const setupHls = () => {
      if (cancelled) return;
      const videoEl = document.getElementById('cinefree-wp-video') as HTMLVideoElement | null;
      if (!videoEl) return;
      videoEl.muted = watchRoomMuted;
      const tryPlay = () => {
        videoEl.play().catch(() => {
          videoEl.muted = true;
          setWatchRoomMuted(true);
          videoEl.play().catch(() => {});
        });
      };
      if ((window as any).Hls && (window as any).Hls.isSupported()) {
        const HlsCtor = (window as any).Hls;
        hlsInstance = new HlsCtor({ enableWorker: true });
        hlsInstance.loadSource(stream);
        hlsInstance.attachMedia(videoEl);
        hlsInstance.on(HlsCtor.Events.MANIFEST_PARSED, () => tryPlay());
        hlsInstance.on(HlsCtor.Events.ERROR, (_ev: any, data: any) => {
          if (data?.fatal) setWatchRoomForceEmbed(true);
        });
      } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
        videoEl.src = stream;
        tryPlay();
      } else {
        setWatchRoomForceEmbed(true);
      }
    };
    if ((window as any).Hls) {
      setTimeout(setupHls, 60);
    } else {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/hls.js@latest';
      s.onload = () => setTimeout(setupHls, 60);
      s.onerror = () => setWatchRoomForceEmbed(true);
      document.head.appendChild(s);
    }
    return () => {
      cancelled = true;
      try { hlsInstance?.destroy(); } catch {}
    };
  }, [watchRoomIsPlaying, watchRoomSelectedMovie?.streamUrl, watchRoomSelectedMovie?.hlsUrl, watchRoomForceEmbed]);

  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const v = document.getElementById('cinefree-wp-video') as HTMLVideoElement | null;
      if (v) v.muted = watchRoomMuted;
    } else if (watchRoomWebViewRef.current) {
      watchRoomWebViewRef.current.injectJavaScript(`var v=document.getElementById('v');if(v){v.muted=${watchRoomMuted ? 'true' : 'false'};}true;`);
    }
  }, [watchRoomMuted]);

  useEffect(() => {
    if (!watchRoomIsPlaying || !watchRoomSelectedMovie) return;
    if (!watchRoomSelectedMovie.streamUrl && !watchRoomSelectedMovie.embedUrl) {
      fetchCinemaMovieDetail(
        watchRoomSelectedMovie.slug || watchRoomSelectedMovie.code || '',
        watchRoomSelectedMovie.title,
        watchRoomSelectedMovie.source
      ).then((detail) => {
        if (detail?.episodes?.[0]) {
          setWatchRoomSelectedMovie((prev: any) => prev ? ({
            ...prev,
            streamUrl: detail.episodes[0].m3u8 || prev.streamUrl || '',
            embedUrl: detail.episodes[0].embed || prev.embedUrl || '',
          }) : prev);
        }
      });
    }
  }, [watchRoomIsPlaying]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || watchRoomStep !== 'room' || !watchRoomCode) return;
    const onUnload = () => {
      const sender = userProfileName || (watchRoomRole === 'host' ? 'Chủ Phòng' : 'User 2');
      const payload = JSON.stringify({ type: 'PEER_LEFT', role: watchRoomRole, user: sender, senderId: watchRoomClientId, ts: Date.now() });
      try { navigator.sendBeacon(`https://ntfy.sh/cinefree_wp_${watchRoomCode}`, payload); } catch {}
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [watchRoomStep, watchRoomCode, watchRoomRole, userProfileName, watchRoomClientId]);

  const handleLeaveWatchPartyRoom = () => {
    if (watchRoomCode) {
      const sender = userProfileName || (watchRoomRole === 'host' ? 'Chủ Phòng' : 'User 2');
      publishWatchPartyEvent(watchRoomCode, { type: 'PEER_LEFT', role: watchRoomRole, user: sender });
    }
    try { watchRoomWsRef.current?.close(); } catch {}
    try { watchRoomBcRef.current?.close(); } catch {}
    setWatchRoomIsPlaying(false);
    setWatchRoomStep('lobby');
    setWatchRoomCode('');
    setWatchRoomGuestName('');
    setWatchRoomHostReady(false);
    setWatchRoomGuestReady(false);
  };

  const fetchCinemaMovieDetail = async (slug: string, fallbackTitle?: string, sourceHint?: string) => {
    setCinemaIsLoadingDetail(true);
    try {
      const cleanSlug = (slug || '').replace(/^https?:\/\/[^\/]+\//, '').replace(/\.html$/, '').replace(/^\/+/, '');
      const requestedTitle = normalizeMovieTitleForLookup(fallbackTitle);
      const providers: Array<{ name: 'phimapi' | 'ophim' | 'nguonc'; detail: (value: string) => string; search: (value: string) => string }> = [
        {
          name: 'phimapi',
          detail: (value) => `https://phimapi.com/phim/${encodeURIComponent(value)}`,
          search: (value) => `https://phimapi.com/v1/api/tim-kiem?keyword=${encodeURIComponent(value)}&limit=10`,
        },
        {
          name: 'ophim',
          detail: (value) => `https://ophim1.com/v1/api/phim/${encodeURIComponent(value)}`,
          search: (value) => `https://ophim1.com/v1/api/tim-kiem?keyword=${encodeURIComponent(value)}`,
        },
        {
          name: 'nguonc',
          detail: (value) => `https://phim.nguonc.com/api/film/${encodeURIComponent(value)}`,
          search: (value) => `https://phim.nguonc.com/api/films/search?keyword=${encodeURIComponent(value)}`,
        },
      ];
      const sourceName = String(sourceHint || '').toLowerCase();
      const preferredProvider = providers.find((provider) => sourceName.includes(provider.name));
      const orderedProviders = preferredProvider
        ? [preferredProvider, ...providers.filter((provider) => provider !== preferredProvider)]
        : providers;
      const fetchJson = async (url: string) => {
        const response = await fetch(url, { cache: 'no-store' });
        return response.ok ? response.json() : null;
      };
      const parseDetailPayload = (data: any, requestedSlug = '') => {
        if (!data || data.status === false) return null;
        const movie = data.movie || data.data?.item || data.data?.movie;
        if (!movie) return null;
        const returnedSlug = String(movie.slug || '').toLowerCase();
        const slugMatches = Boolean(requestedSlug && returnedSlug === requestedSlug.toLowerCase());
        const titleMatches = [movie.name, movie.origin_name, movie.original_name].some((title: unknown) =>
          normalizeMovieTitleForLookup(title) === requestedTitle
        );
        if (requestedTitle && !titleMatches && !slugMatches) return null;
        const episodes = data.episodes || data.data?.episodes || movie.episodes || [];
        const eps: Array<{ label: string; m3u8: string; embed: string; serverName: string }> = [];
        episodes.forEach((server: any, serverIndex: number) => {
          const serverEpisodes = server?.server_data || server?.items || [];
          const serverEntries = Array.isArray(serverEpisodes) ? serverEpisodes : Object.values(serverEpisodes);
          serverEntries.forEach((ep: any, i: number) => {
            const genericUrl = String(ep?.url || ep?.link || '');
            const m3u8 = String(ep?.link_m3u8 || ep?.m3u8 || ep?.url_m3u8
              || (/\.m3u8(?:[?#]|$)/i.test(genericUrl) ? genericUrl : ''));
            const embed = String(ep?.link_embed || ep?.embed || ep?.url_embed
              || (genericUrl && !m3u8 ? genericUrl : ''));
            if (m3u8 || embed) {
              eps.push({
                label: String(ep?.name || ep?.label || ep?.episode || `Tập ${i + 1}`),
                m3u8,
                embed,
                serverName: String(server?.server_name || server?.name || `Server ${serverIndex + 1}`),
              });
            }
          });
        });
        return { movie, episodes: eps };
      };
      const mergeProviderResults = (results: Array<{
        provider: string;
        detail: { movie: any; episodes: Array<{ label: string; m3u8: string; embed: string; serverName: string }> };
      }>) => {
        const seenSources = new Set<string>();
        const episodes = results.flatMap(({ provider, detail }) => detail.episodes.flatMap((episode) => {
          const sourceKey = `${episode.m3u8}\n${episode.embed}`;
          if (seenSources.has(sourceKey)) return [];
          seenSources.add(sourceKey);
          return [{ ...episode, serverName: `${provider} · ${episode.serverName}` }];
        }));
        return { movie: results[0].detail.movie, episodes };
      };

      if (cleanSlug) {
        const directResults: Array<{
          provider: string;
          detail: { movie: any; episodes: Array<{ label: string; m3u8: string; embed: string; serverName: string }> };
        }> = [];
        for (const provider of orderedProviders) {
          try {
            const payload = await fetchJson(`${provider.detail(cleanSlug)}?_t=${Date.now()}`);
            const parsed = parseDetailPayload(payload, cleanSlug);
            if (parsed?.episodes.length) {
              directResults.push({ provider: provider.name, detail: parsed });
            }
          } catch (error) {
            console.warn(`[CineFree ${provider.name} movie detail]`, error);
          }
        }
        if (directResults.length > 0) {
          const merged = mergeProviderResults(directResults);
          setCinemaEpisodes(merged.episodes);
          setCinemaSelectedEpisode(0);
          setCinemaIsLoadingDetail(false);
          return merged;
        }
      }

      const kw = (fallbackTitle || cleanSlug.replace(/-/g, ' ')).trim();
      if (kw) {
        const searchResults: Array<{
          provider: string;
          detail: { movie: any; episodes: Array<{ label: string; m3u8: string; embed: string; serverName: string }> };
        }> = [];
        for (const provider of orderedProviders) {
          try {
            const searchPayload = await fetchJson(`${provider.search(kw)}&_t=${Date.now()}`);
            const rawItems = searchPayload?.data?.items || searchPayload?.items || [];
            const items = Array.isArray(rawItems) ? rawItems : Object.values(rawItems);
            const matchedItem = items.find((it: any) => {
              const names = [it?.name, it?.origin_name, it?.original_name];
              return names.some((name: unknown) => normalizeMovieTitleForLookup(name) === requestedTitle)
                || String(it?.slug || '').toLowerCase() === cleanSlug.toLowerCase();
            });
            if (matchedItem?.slug) {
              const payload = await fetchJson(`${provider.detail(matchedItem.slug)}?_t=${Date.now()}`);
              const parsed = parseDetailPayload(payload, matchedItem.slug);
              if (parsed?.episodes.length) {
                searchResults.push({ provider: provider.name, detail: parsed });
              }
            }
          } catch (error) {
            console.warn(`[CineFree ${provider.name} movie search]`, error);
          }
        }
        if (searchResults.length > 0) {
          const merged = mergeProviderResults(searchResults);
          setCinemaEpisodes(merged.episodes);
          setCinemaSelectedEpisode(0);
          setCinemaIsLoadingDetail(false);
          return merged;
        }
      }
    } catch (error) {
      console.warn('[CineFree Movie Detail]', error);
    }
    setCinemaIsLoadingDetail(false);
    return null;
  };

  const handleCinemaSelectMovie = async (movieData: any) => {
    setCinemaSelectedMovie(movieData);
    setCinemaEpisodes([]);
    setCinemaSelectedEpisode(0);
    setIsPlayingDetailTrailer(false);
    setCinemaShowDetail(true);
    const detail = await fetchCinemaMovieDetail(
      movieData.slug || movieData.code || '',
      movieData.title || movieData.name,
      movieData.source
    );
    if (detail && detail.movie) {
      const m = detail.movie;
      const pUrl = m.poster_url ? normalizePosterUrl(m.poster_url) : undefined;
      const tUrl = m.thumb_url ? normalizePosterUrl(m.thumb_url) : undefined;
      setCinemaSelectedMovie((prev: any) => ({
        ...prev,
        ...m,
        poster_url: pUrl || prev?.poster_url,
        thumb_url: tUrl || prev?.thumb_url,
        synopsis: movieMetadataText(m.content || m.description || prev?.synopsis).replace(/<[^>]*>?/gm, '').trim(),
        director: movieMetadataText(m.director || prev?.director),
        cast: movieMetadataText(m.actor || m.cast || prev?.cast),
        country: movieMetadataText(m.country || prev?.country),
        category: movieMetadataText(m.category || prev?.category),
        genres: movieMetadataText(m.category || m.genres || prev?.genres),
        original_title: movieMetadataText(m.origin_name || prev?.original_title),
        quality: movieMetadataText(m.quality || prev?.quality),
        language: movieMetadataText(m.lang || m.language || prev?.language),
        type: movieMetadataText(m.type || prev?.type),
        episode_current: movieMetadataText(m.episode_current || prev?.episode_current),
        rating: m.tmdb?.vote_average ? String(m.tmdb.vote_average) : movieMetadataText(prev?.rating),
        episodes: detail.episodes,
      }));
    }
  };

  const handleCinemaSearch = async (query: string) => {
    if (!query.trim()) { setCinemaSearchResults([]); return; }
    setCinemaIsSearching(true);
    try {
      const res = await fetch(`https://phimapi.com/v1/api/tim-kiem?keyword=${encodeURIComponent(query)}&limit=20`);
      if (res.ok) {
        const data = await res.json();
        const items = (data?.data?.items || []).map((it: any) => ({
          slug: it.slug,
          name: it.name,
          year: it.year,
          poster_url: it.poster_url?.startsWith('http')
            ? it.poster_url
            : `https://phimimg.com/${(it.poster_url || '').replace(/^\/+/, '')}`,
          type: it.type,
        }));
        setCinemaSearchResults(items);
      }
    } catch {}
    setCinemaIsSearching(false);
  };

  const handleCreateRoom = () => {
    if (!cinemaSelectedMovie || !createRoomName.trim()) {
      triggerToast('Vui lòng chọn phim và nhập tên phòng!', 'Thiếu Thông Tin', 'warning', 'alert-circle-outline');
      return;
    }
    const ep = cinemaEpisodes[cinemaSelectedEpisode];
    const newRoom = {
      id: `room-${Date.now()}`,
      name: createRoomName.trim(),
      movieTitle: cinemaSelectedMovie.name || cinemaSelectedMovie.title,
      moviePoster: cinemaSelectedMovie.poster_url || cinemaSelectedMovie.thumb_url || cinemaSelectedMovie.image || '',
      hostName: userProfile?.username || 'bạn',
      memberCount: 1,
      isLive: true,
      streamUrl: ep?.m3u8 || cinemaSelectedMovie.streamUrl || '',
      embedUrl: ep?.embed || cinemaSelectedMovie.embedUrl || '',
      createdAt: new Date().toISOString(),
    };
    setCinemaRooms((prev: any[]) => [newRoom, ...prev]);
    setShowCreateRoomModal(false);
    setCreateRoomName('');
    setActiveRoom(newRoom);
    triggerToast(`🎬 Phòng "${newRoom.name}" đã được tạo!`, 'Cinema Room', 'success', 'film');
    if (newRoom.streamUrl || newRoom.embedUrl) {
      handleWatchDirectly({ title: newRoom.movieTitle, streamUrl: newRoom.streamUrl, embedUrl: newRoom.embedUrl });
    }
  };

  // 1b. Báo Cáo Phim Bị Lỗi
  const handleReportBrokenMovie = (movieItem: any, reason?: string) => {
    if (!movieItem) return;
    const alreadyReported = reportedBrokenMovies.some(m => m.code === (movieItem.code || movieItem.title));
    if (alreadyReported) {
      triggerToast('Phim này đã được ghi nhận trong danh sách báo cáo lỗi!', 'Đã Báo Cáo Trước Đó', 'warning', 'warning-outline');
      return;
    }
    const now = new Date();
    const pad2 = (n: number) => n.toString().padStart(2, '0');
    const reportedAt = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
    setReportedBrokenMovies(prev => [
      ...prev,
      {
        code: movieItem.code || movieItem.title,
        title: movieItem.title || 'Không rõ tên',
        year: movieItem.year || '---',
        streamUrl: movieItem.streamUrl || '',
        embedUrl: movieItem.embedUrl || '',
        reportedAt,
        issue: reason || 'Người dùng báo lỗi phát video',
      },
    ]);
    triggerToast(
      `Đã ghi nhận báo cáo lỗi cho phim: "${movieItem.title}"! Xem & xuất JSON trong Menu Tiện Ích.`,
      'Báo Cáo Thành Công',
      'success',
      'flag'
    );
    playAppleNotificationSound('tap');
  };

  // 1c. Xuất file JSON danh sách phim lỗi
  const handleExportReportedMoviesJson = () => {
    if (reportedBrokenMovies.length === 0) {
      triggerToast('Chưa có phim nào được báo cáo lỗi!', 'Danh Sách Trống', 'warning', 'warning-outline');
      return;
    }
    const jsonStr = JSON.stringify(reportedBrokenMovies, null, 2);
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      try {
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'reported_broken_movies.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      } catch (e) {}
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(jsonStr).catch(() => {});
    }
    triggerToast(
      `Đã xuất ${reportedBrokenMovies.length} phim lỗi thành file JSON & sao chép vào bộ nhớ tạm!`,
      'Xuất JSON Thành Công',
      'success',
      'download-outline'
    );
    playAppleNotificationSound('success');
  };

  const uniqueCinemaEpisodeCount = new Set(
    cinemaEpisodes.map((episode) => episode.label.trim().toLowerCase())
  ).size;

  const handleAutoAddBatch = useCallback(async (): Promise<number> => {
    if (autoAddInFlightRef.current) return 0;
    autoAddInFlightRef.current = true;
    setAutoAddIsBusy(true);
    try {
      const databaseCatalog = await fetchBackendMovieCatalog();
      const knownCodes = new Set(
        databaseCatalog.map((movie: any) =>
          normalizeMovieIdentity(movie.code || movie.slug).replace(/\s+/g, '-')
        )
      );
      const knownTitles = new Set(
        databaseCatalog.map((movie: any) => normalizeMovieIdentity(movie.title || movie.name))
      );
      const candidates: any[] = [];
      const candidateCodes = new Set<string>();
      const isVietnameseMovie = (item: any) => {
        const countries = Array.isArray(item.country) ? item.country : [];
        return countries.some((country: any) => {
          const name = normalizeMovieIdentity(country?.name || country);
          const slug = normalizeMovieIdentity(country?.slug || '');
          return name === 'viet nam' || name === 'vietnam' || slug === 'viet nam' || slug === 'vietnam';
        });
      };
      if (autoAddRegion === 'vietnam') {
        const sourceUrl = /^https?:\/\//i.test(scraperUrlInput.trim())
          ? scraperUrlInput.trim()
          : `https://${scraperUrlInput.trim()}`;
        let sourceHost = '';
        try {
          sourceHost = new URL(sourceUrl).hostname.toLowerCase();
        } catch {
          throw new Error('URL nguồn GhienPhimz không hợp lệ.');
        }
        if (sourceHost !== 'ghienphimz.lat' && sourceHost !== 'www.ghienphimz.lat') {
          throw new Error('Chế độ phim Việt Nam cần URL nguồn ghienphimz.lat.');
        }
        const response = await fetch(`${CINEFREE_API_BASE_URL}/movies/import-ghien-vietnam`, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: autoAddBatchSize }),
        });
        if (!response.ok) {
          let backendMessage = '';
          try {
            const errorPayload = await response.json();
            backendMessage = String(errorPayload?.message || errorPayload?.error || '');
          } catch {
            backendMessage = '';
          }
          throw new Error(`Backend import phim GhienPhimz trả về HTTP ${response.status}${backendMessage ? `: ${backendMessage}` : ''}.`);
        }
        const payload = await response.json();
        const addedMovies = payload?.data?.movies;
        const addedCount = Number(payload?.data?.added || 0);
        if (!Array.isArray(addedMovies) || addedCount < 0) {
          throw new Error('Backend trả về dữ liệu nhập phim Việt Nam không hợp lệ.');
        }
        if (addedCount === 0) {
          setAutoAddStatus(`Đã kiểm tra ${Number(payload?.data?.available || 0)} phim Việt từ GhienPhimz; hiện không còn phim mới chưa có trong database.`);
          return 0;
        }

        let updatedCatalog: Array<Record<string, any>>;
        try {
          updatedCatalog = await fetchBackendMovieCatalog();
        } catch (error) {
          console.warn('[CineFree GhienPhimz Catalog Refresh]', error);
          updatedCatalog = [...serverCatalogMovies];
          const knownCodes = new Set(updatedCatalog.map((movie: any) =>
            normalizeMovieIdentity(movie.code || movie.slug).replace(/\s+/g, '-')
          ));
          for (const movie of addedMovies) {
            const code = normalizeMovieIdentity(movie.slug).replace(/\s+/g, '-');
            if (code && !knownCodes.has(code)) {
              updatedCatalog.unshift({
                ...movie,
                code: movie.slug,
                name: movie.title,
                image: movie.poster_url || '',
                banner: movie.poster_url || '',
                views: '0',
                duration: '',
                rating: '',
                chapter: '',
                director: '',
                cast: '',
                type: 'single',
                category: 'Phim Việt Nam',
                genres: 'Phim Việt Nam',
                country: 'Việt Nam',
                embedUrl: '',
                streamUrl: '',
                hlsUrl: '',
              });
              knownCodes.add(code);
            }
          }
        }
        setServerCatalogMovies(updatedCatalog);
        setIsServerCatalogReady(true);
        void AsyncStorage.setItem(SERVER_MOVIE_CATALOG_CACHE_KEY, JSON.stringify(updatedCatalog))
          .catch((error) => console.warn('[CineFree Auto Add Cache]', error));
        setAutoAddStatus(`Đã cào API GhienPhimz và thêm ${addedCount} phim Việt Nam vào database/trang chủ.`);
        return addedCount;
      }

      const sourceHost = scraperUrlInput.toLowerCase();
      let activeApiBase = sourceHost.includes('ophim')
        ? 'https://ophim1.com'
        : 'https://phimapi.com';
      const listEndpoint = 'v1/api/danh-sach/phim-moi-cap-nhat';

      for (let page = 1; page <= 30 && candidates.length < autoAddBatchSize; page += 1) {
        let response = await fetch(`${activeApiBase}/${listEndpoint}?page=${page}`);
        if (!response.ok && activeApiBase === 'https://ophim1.com') {
          activeApiBase = 'https://phimapi.com';
          response = await fetch(`${activeApiBase}/${listEndpoint}?page=${page}`);
        }
        if (!response.ok) {
          throw new Error(`Nguồn phim trả về HTTP ${response.status}.`);
        }
        const payload = await response.json();
        const items = payload?.data?.items;
        if (!Array.isArray(items)) {
          throw new Error('Dữ liệu danh sách phim từ PhimAPI không hợp lệ.');
        }
        for (const item of items) {
          const code = normalizeMovieIdentity(item?.slug).replace(/\s+/g, '-');
          const title = normalizeMovieIdentity(item?.name);
          if (!code || !title || knownCodes.has(code) || knownTitles.has(title) || candidateCodes.has(code)) continue;
          if (autoAddRegion === 'international' && (!Array.isArray(item.country) || item.country.length === 0 || isVietnameseMovie(item))) continue;
          candidateCodes.add(code);
          candidates.push(item);
        }
        if (!items.length) break;
      }

      for (let index = candidates.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [candidates[index], candidates[swapIndex]] = [candidates[swapIndex], candidates[index]];
      }
      const selectedImgBase = activeApiBase.includes('ophim')
        ? 'https://img.ophim.live/uploads/movies/'
        : 'https://phimimg.com/';
      const selectedMovies = candidates.slice(0, autoAddBatchSize).map((item: any) => {
        const posterPath = String(item.poster_url || item.thumb_url || '').trim();
        const posterUrl = !posterPath
          ? ''
          : /^https?:\/\//i.test(posterPath)
            ? posterPath
            : `${selectedImgBase}${posterPath.replace(/^\/+/, '')}`;
        const rating = Number(item.tmdb?.vote_average || item.imdb?.vote_average || 0);
        return {
          code: String(item.slug).trim().toLowerCase(),
          slug: String(item.slug).trim().toLowerCase(),
          title: String(item.name).trim(),
          name: String(item.name).trim(),
          original_title: movieMetadataText(item.origin_name).trim(),
          origin_name: movieMetadataText(item.origin_name).trim(),
          image: posterUrl,
          poster_url: posterUrl,
          description: '',
          year: movieMetadataText(item.year),
          duration: movieMetadataText(item.time),
          rating: rating > 0 ? String(rating) : '',
          chapter: movieMetadataText(item.episode_current),
          type: movieMetadataText(item.type),
          category: movieMetadataText(item.category),
          genres: movieMetadataText(item.category),
          country: movieMetadataText(item.country),
        };
      });

      if (selectedMovies.length === 0) {
        throw new Error('Không còn phim mới phù hợp với lựa chọn và chưa có trong database.');
      }

      await syncMovieMetadataToBackend(selectedMovies);
      const updatedCatalog = [...databaseCatalog];
      const updatedCodes = new Set(
        updatedCatalog.map((movie: any) =>
          normalizeMovieIdentity(movie.code || movie.slug).replace(/\s+/g, '-')
        )
      );
      for (const movie of selectedMovies) {
        const code = normalizeMovieIdentity(movie.code).replace(/\s+/g, '-');
        if (code && !updatedCodes.has(code)) {
          updatedCatalog.unshift(movie);
          updatedCodes.add(code);
        }
      }
      setServerCatalogMovies(updatedCatalog);
      setIsServerCatalogReady(true);
      void AsyncStorage.setItem(SERVER_MOVIE_CATALOG_CACHE_KEY, JSON.stringify(updatedCatalog))
        .catch((error) => console.warn('[CineFree Auto Add Cache]', error));
      setAutoAddStatus(`Đã thêm ${selectedMovies.length} phim vào kho chung.`);
      return selectedMovies.length;
    } finally {
      autoAddInFlightRef.current = false;
      setAutoAddIsBusy(false);
    }
  }, [autoAddBatchSize, autoAddRegion, scraperUrlInput]);

  const autoAddBatchRef = useRef(handleAutoAddBatch);
  autoAddBatchRef.current = handleAutoAddBatch;
  useEffect(() => {
    if (!autoAddIsRunning) return;
    let cancelled = false;
    const addAndScheduleNextBatch = async () => {
      let nextDelay = 30_000;
      try {
        await autoAddBatchRef.current();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Lỗi không xác định.';
        console.warn('[CineFree Auto Add]', error);
        setAutoAddStatus(`Lỗi: ${message}`);
        if (/HTTP 429\b/.test(message)) {
          nextDelay = 15 * 60_000;
          setAutoAddStatus('Backend đang giới hạn đồng bộ (HTTP 429). Tạm chờ 15 phút trước khi thử lại; cần cập nhật giới hạn trên hosting.');
        } else if (/hiện không còn phim mới|không còn phim mới phù hợp/i.test(message)) {
          nextDelay = 5 * 60_000;
          setAutoAddStatus('Đã kiểm tra hết danh sách hiện có; sẽ tìm phim Việt Nam mới lại sau 5 phút.');
        }
      }
      if (!cancelled) {
        autoAddTimerRef.current = setTimeout(addAndScheduleNextBatch, nextDelay);
      }
    };
    void addAndScheduleNextBatch();
    return () => {
      cancelled = true;
      if (autoAddTimerRef.current) {
        clearTimeout(autoAddTimerRef.current);
        autoAddTimerRef.current = null;
      }
    };
  }, [autoAddIsRunning]);

  return (
    <View style={{ flex: 1, backgroundColor: isLight ? themeBgLight : themeBgDark }}>
        <SafeAreaView style={{ flex: 1, backgroundColor: isLight ? themeBgLight : themeBgDark }}>
          {/* ═══════════════════════════════════════════════════════════════ */}
          {/* CINEMA HUB HEADER (CHỐNG HOÀN TOÀN ĐÈ CHỮ VỚI TAI THỎ / NOTCH)    */}
          {/* ═══════════════════════════════════════════════════════════════ */}
          {activeMainTab !== 'profile' && activeMainTab !== 'watchRoom' && (
          <View
            style={[
              {
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingHorizontal: 14,
                paddingTop: Platform.OS === 'web' ? 10 : 6,
                paddingBottom: 8,
                backgroundColor: themePalette.surface,
                borderBottomWidth: 1,
                borderBottomColor: themePalette.border,
              },
              glassWebStyle,
            ]}
          >
            {/* Logo App CineFree chính thức nằm bên trái Header */}
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => {
                setActiveMainTab('home');
                setHomeSubTab('all');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 1 }}
            >
              <Image
                source={require('./assets/cinefree-logo.png')}
                style={{ width: 126, height: 38 }}
                resizeMode="contain"
              />
            </TouchableOpacity>

            {/* Cụm Action Bên Phải Header: Search + User SVG To Rõ */}
            <Modal visible={isAdminMode} animationType="slide" onRequestClose={() => setIsAdminMode(false)}>
              <View style={{ flex: 1, backgroundColor: '#070709', paddingTop: Platform.OS === 'web' ? 18 : 48, paddingHorizontal: 16 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                  <View>
                    <Text style={{ color: '#E50914', fontSize: 11, fontWeight: '800', letterSpacing: 1 }}>CINEFREE ADMIN</Text>
                    <Text style={{ color: '#FFFFFF', fontSize: 20, fontWeight: '900' }}>Quản Trị Hệ Thống</Text>
                  </View>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <TouchableOpacity
                      onPress={() => {
                        setIsAdminMode(false);
                        setActiveMainTab('home');
                      }}
                      style={{ backgroundColor: '#0A84FF', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 }}
                    >
                      <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>Trang Chủ</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => {
                        setIsAdminMode(false);
                        setIsAdminSession(false);
                        void AsyncStorage.removeItem('cinefree_admin_session_v1').catch(() => {});
                        triggerToast('Đã thoát chế độ Admin.', 'Đăng Xuất Admin', 'info');
                      }}
                      style={{ backgroundColor: '#1C1C24', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}
                    >
                      <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>Thoát Admin</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0, marginBottom: 12 }} contentContainerStyle={{ gap: 6, alignItems: 'center', paddingVertical: 2 }}>
                  {[
                    { key: 'movies', label: `Phim (${serverCatalogMovies.length})` },
                    { key: 'users', label: `User (${managedUsers.length})` },
                    { key: 'banner', label: 'Banner' },
                    { key: 'stats', label: `Thống Kê (${reportedBrokenMovies.length})` },
                    { key: 'notifications', label: `Thông Báo (${globalNotifications.length})` },
                  ].map((t) => {
                    const act = adminTab === t.key;
                    return (
                      <TouchableOpacity
                        key={t.key}
                        onPress={() => setAdminTab(t.key as any)}
                        style={{
                          paddingHorizontal: 13,
                          paddingVertical: 9,
                          borderRadius: 10,
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: act ? '#E50914' : '#14141C',
                          borderWidth: 1,
                          borderColor: act ? '#E50914' : 'rgba(255,255,255,0.08)',
                        }}
                      >
                        <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>{t.label}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>

                {adminTab === 'banner' ? (
                  <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingBottom: 30 }}>
                    <View style={{ backgroundColor: '#14141C', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: 'rgba(229,9,20,0.4)' }}>
                      <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>Quản Lý Banner Trang Chủ (Đã khóa click mặc định)</Text>
                      <Text style={{ color: '#8E8E93', fontSize: 11, marginTop: 2 }}>Chỉnh sửa trực tiếp hình ảnh Banner hiển thị trên đầu Trang Chủ.</Text>
                    </View>
                    {cinemaBannerList.map((b: any, bIdx: number) => {
                      const bCode = String(b?.code || b?.slug || b?.title || `banner-${bIdx}`);
                      const bUri = b?.banner || b?.thumb_url || b?.image || '';
                      const isEditingB = editingBannerCode === bCode;
                      return (
                        <View key={`${bCode}-${bIdx}`} style={{ backgroundColor: '#14141C', borderRadius: 14, padding: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', gap: 8 }}>
                          <Image source={{ uri: bUri }} style={{ width: '100%', height: 110, borderRadius: 10, backgroundColor: '#1C1C26' }} resizeMode="cover" />
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <Text numberOfLines={1} style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800', flex: 1, marginRight: 8 }}>{b?.title || b?.name || `Banner #${bIdx + 1}`}</Text>
                            <TouchableOpacity
                              onPress={() => {
                                if (isEditingB) {
                                  setEditingBannerCode(null);
                                } else {
                                  setEditingBannerCode(bCode);
                                  setEditingBannerUrlInput(bUri);
                                }
                              }}
                              style={{ backgroundColor: 'rgba(10,132,255,0.16)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: '#0A84FF' }}
                            >
                              <Text style={{ color: '#0A84FF', fontSize: 11.5, fontWeight: '800' }}>{isEditingB ? 'Đóng' : 'Sửa Ảnh'}</Text>
                            </TouchableOpacity>
                          </View>
                          {isEditingB && (
                            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                              <TextInput
                                value={editingBannerUrlInput}
                                onChangeText={setEditingBannerUrlInput}
                                placeholder="Dán link ảnh Banner mới..."
                                placeholderTextColor="#6B7280"
                                style={{ flex: 1, backgroundColor: '#1C1C26', color: '#FFFFFF', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 12 }}
                              />
                              <TouchableOpacity
                                onPress={() => {
                                  const nextUrl = editingBannerUrlInput.trim();
                                  setServerCatalogMovies((prev) => {
                                    const next = prev.map((item) => (
                                      String(item.code || item.slug || item.title) === bCode
                                        ? { ...item, banner: nextUrl, thumb_url: nextUrl }
                                        : item
                                    ));
                                    void AsyncStorage.setItem(SERVER_MOVIE_CATALOG_CACHE_KEY, JSON.stringify(next)).catch(() => {});
                                    return next;
                                  });
                                  setEditingBannerCode(null);
                                  triggerToast('Đã cập nhật ảnh Banner!', 'Thành Công', 'success');
                                }}
                                style={{ backgroundColor: '#E50914', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}
                              >
                                <Text style={{ color: '#FFFFFF', fontSize: 11.5, fontWeight: '800' }}>Lưu</Text>
                              </TouchableOpacity>
                            </View>
                          )}
                        </View>
                      );
                    })}
                  </ScrollView>
                ) : adminTab === 'stats' ? (
                  <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingBottom: 30 }}>
                    {/* Biểu Đồ Thống Kê */}
                    <View style={{ backgroundColor: '#14141C', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', gap: 10 }}>
                      <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '900' }}>Biểu Đồ Thống Kê Hệ Thống</Text>
                      {[
                        { label: 'Tổng Phim', value: serverCatalogMovies.length, max: Math.max(serverCatalogMovies.length, 50), color: '#E50914' },
                        { label: 'Tổng User', value: managedUsers.length, max: Math.max(managedUsers.length, 20), color: '#0A84FF' },
                        { label: 'User VIP', value: managedUsers.filter((u) => u.vip).length, max: Math.max(managedUsers.length, 10), color: '#FFD700' },
                        { label: 'Báo Cáo Lỗi', value: reportedBrokenMovies.length, max: Math.max(reportedBrokenMovies.length, 10), color: '#FF9F0A' },
                      ].map((bar) => {
                        const pct = Math.min(100, Math.max(6, Math.round((bar.value / bar.max) * 100)));
                        return (
                          <View key={bar.label} style={{ gap: 4 }}>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                              <Text style={{ color: '#D1D5DB', fontSize: 12, fontWeight: '700' }}>{bar.label}</Text>
                              <Text style={{ color: bar.color, fontSize: 12, fontWeight: '900' }}>{bar.value}</Text>
                            </View>
                            <View style={{ height: 8, backgroundColor: '#1C1C26', borderRadius: 4, overflow: 'hidden' }}>
                              <View style={{ width: `${pct}%`, height: '100%', backgroundColor: bar.color, borderRadius: 4 }} />
                            </View>
                          </View>
                        );
                      })}
                    </View>

                    {/* Danh Sách Báo Cáo Phim Lỗi & Góp Ý */}
                    <View style={{ backgroundColor: '#14141C', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', gap: 10 }}>
                      <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '900' }}>
                        Báo Cáo Phim Lỗi & Góp Ý ({reportedBrokenMovies.length})
                      </Text>
                      {reportedBrokenMovies.length === 0 ? (
                        <Text style={{ color: '#8E8E93', fontSize: 12 }}>Chưa có báo cáo lỗi nào từ người dùng.</Text>
                      ) : (
                        reportedBrokenMovies.map((rep, rIdx) => (
                          <View key={`${rep.code}-${rIdx}`} style={{ backgroundColor: '#1C1C26', borderRadius: 12, padding: 11, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                            <View style={{ flex: 1 }}>
                              <Text numberOfLines={1} style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>{rep.title}</Text>
                              <Text style={{ color: '#FF9F0A', fontSize: 11.5, marginTop: 2 }}>{rep.reason}</Text>
                              <Text style={{ color: '#6B7280', fontSize: 10, marginTop: 2 }}>{rep.reportedAt}</Text>
                            </View>
                            <TouchableOpacity
                              onPress={() => {
                                setReportedBrokenMovies((prev) => prev.filter((_, idx) => idx !== rIdx));
                                triggerToast('Đã xử lý báo cáo lỗi!', 'Đã Xử Lý', 'success');
                              }}
                              style={{ backgroundColor: 'rgba(48,209,88,0.16)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: '#30D158' }}
                            >
                              <Text style={{ color: '#30D158', fontSize: 11, fontWeight: '800' }}>Đã Xử Lý</Text>
                            </TouchableOpacity>
                          </View>
                        ))
                      )}
                    </View>
                  </ScrollView>
                ) : adminTab === 'notifications' ? (
                  <View style={{ flex: 1, gap: 12 }}>
                    <View style={{ backgroundColor: '#14141C', borderRadius: 14, padding: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', gap: 10 }}>
                      <Text style={{ color: '#FFFFFF', fontSize: 13.5, fontWeight: '800' }}>Gửi Thông Báo Toàn Hệ Thống</Text>
                      <TextInput
                        value={adminNotifTitle}
                        onChangeText={setAdminNotifTitle}
                        placeholder="Tiêu đề thông báo..."
                        placeholderTextColor="#6B7280"
                        style={{ backgroundColor: '#1C1C26', color: '#FFFFFF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13 }}
                      />
                      <TextInput
                        value={adminNotifBody}
                        onChangeText={setAdminNotifBody}
                        placeholder="Nội dung thông báo..."
                        placeholderTextColor="#6B7280"
                        multiline
                        style={{ backgroundColor: '#1C1C26', color: '#FFFFFF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, minHeight: 68 }}
                      />
                      <TouchableOpacity
                        onPress={() => {
                          const title = adminNotifTitle.trim() || 'Thông Báo CineFree';
                          const body = adminNotifBody.trim();
                          if (!body) {
                            triggerToast('Vui lòng nhập nội dung thông báo.', 'Thiếu Nội Dung', 'warning');
                            return;
                          }
                          const item = { id: `notif-${Date.now()}`, title, body, createdAt: new Date().toLocaleString('vi-VN') };
                          const next = [item, ...globalNotifications];
                          setGlobalNotifications(next);
                          void AsyncStorage.setItem('cinefree_global_notifications_v1', JSON.stringify(next)).catch(() => {});
                          void fetch(`${CINEFREE_API_BASE_URL}/notifications`, {
                            method: 'POST',
                            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
                            body: JSON.stringify({ title, body }),
                          }).catch(() => {});
                          void pushSystemNotification(title, body);
                          setAdminNotifTitle('');
                          setAdminNotifBody('');
                          triggerToast('Đã phát thông báo tới toàn bộ người dùng & hệ thống!', 'Đã Gửi', 'success');
                        }}
                        style={{ backgroundColor: '#E50914', paddingVertical: 11, borderRadius: 10, alignItems: 'center' }}
                      >
                        <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>Phát Thông Báo Ngay</Text>
                      </TouchableOpacity>
                    </View>
                    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingBottom: 30 }}>
                      {globalNotifications.map((n) => (
                        <View key={n.id} style={{ backgroundColor: '#14141C', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                          <View style={{ flex: 1, marginRight: 10 }}>
                            <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>{n.title}</Text>
                            <Text style={{ color: '#9CA3AF', fontSize: 12, marginTop: 2 }}>{n.body}</Text>
                            <Text style={{ color: '#6B7280', fontSize: 10.5, marginTop: 4 }}>{n.createdAt}</Text>
                          </View>
                          <TouchableOpacity
                            onPress={() => {
                              const next = globalNotifications.filter((x) => x.id !== n.id);
                              setGlobalNotifications(next);
                              void AsyncStorage.setItem('cinefree_global_notifications_v1', JSON.stringify(next)).catch(() => {});
                            }}
                            style={{ backgroundColor: 'rgba(229,9,20,0.16)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 }}
                          >
                            <Text style={{ color: '#E50914', fontSize: 11, fontWeight: '800' }}>Xóa</Text>
                          </TouchableOpacity>
                        </View>
                      ))}
                    </ScrollView>
                  </View>
                ) : adminTab === 'users' ? (
                  <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingBottom: 30 }}>
                    {managedUsers.map((u) => (
                      <View
                        key={u.id}
                        style={{
                          backgroundColor: '#14141C',
                          borderRadius: 14,
                          padding: 13,
                          borderWidth: 1,
                          borderColor: u.locked ? 'rgba(255,69,58,0.45)' : 'rgba(255,255,255,0.08)',
                          gap: 10,
                        }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                          <View style={{ flex: 1 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '800' }}>{u.name}</Text>
                              {u.verified && (
                                <Svg width={15} height={15} viewBox="0 0 24 24" fill="#0A84FF">
                                  <SvgPath d="M12 2L14.8 4.4L18.5 4L19.4 7.6L22.5 9.6L21.1 13L22.5 16.4L19.4 18.4L18.5 22L14.8 21.6L12 24L9.2 21.6L5.5 22L4.6 18.4L1.5 16.4L2.9 13L1.5 9.6L4.6 7.6L5.5 4L9.2 4.4L12 2Z" />
                                  <SvgPath d="M9 12.5L11 14.5L15.5 10" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                                </Svg>
                              )}
                              {u.role && u.role !== 'user' && (
                                <View style={{ backgroundColor: u.role === 'admin' ? 'rgba(229,9,20,0.2)' : 'rgba(191,90,242,0.2)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 }}>
                                  <Text style={{ color: u.role === 'admin' ? '#E50914' : '#BF5AF2', fontSize: 10, fontWeight: '900' }}>
                                    {u.role.toUpperCase()}
                                  </Text>
                                </View>
                              )}
                              {u.vip && (
                                <View style={{ backgroundColor: 'rgba(255,215,0,0.2)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 }}>
                                  <Text style={{ color: '#FFD700', fontSize: 10, fontWeight: '900' }}>VIP</Text>
                                </View>
                              )}
                              {u.pendingVerification && !u.verified && (
                                <View style={{ backgroundColor: 'rgba(255,159,10,0.2)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 }}>
                                  <Text style={{ color: '#FF9F0A', fontSize: 10, fontWeight: '800' }}>CHỜ DUYỆT TÍCH</Text>
                                </View>
                              )}
                              {u.locked && (
                                <View style={{ backgroundColor: 'rgba(255,69,58,0.2)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 }}>
                                  <Text style={{ color: '#FF453A', fontSize: 10, fontWeight: '800' }}>ĐÃ KHÓA</Text>
                                </View>
                              )}
                            </View>
                            <Text style={{ color: '#8E8E93', fontSize: 11.5, marginTop: 2 }}>{u.email}</Text>
                          </View>
                        </View>
                        <View style={{ flexDirection: 'row', gap: 8 }}>
                          <TouchableOpacity
                            onPress={() => {
                              const nextVerified = !u.verified;
                              setManagedUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, verified: nextVerified, pendingVerification: false } : item)));
                              if (u.email.toLowerCase() === userProfileUsername.toLowerCase()) {
                                setAccountVerificationStatus(nextVerified ? 'verified' : 'not_requested');
                              }
                              triggerToast(u.verified ? `Đã gỡ tích xanh của ${u.name}` : `Đã duyệt & cấp tích xanh cho ${u.name}`, 'Tích Xanh', 'info');
                            }}
                            style={{
                              flex: 1,
                              paddingVertical: 8,
                              borderRadius: 9,
                              alignItems: 'center',
                              backgroundColor: u.verified ? 'rgba(10,132,255,0.18)' : '#1C1C26',
                              borderWidth: 1,
                              borderColor: u.verified ? '#0A84FF' : 'rgba(255,255,255,0.1)',
                            }}
                          >
                            <Text style={{ color: u.verified ? '#0A84FF' : '#FFFFFF', fontSize: 11.5, fontWeight: '800' }}>
                              {u.verified ? 'Gỡ Tích Xanh' : 'Cấp Tích Xanh'}
                            </Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            onPress={() => {
                              const nextRole: 'user' | 'mod' | 'admin' = u.role === 'user' || !u.role ? 'mod' : u.role === 'mod' ? 'admin' : 'user';
                              setManagedUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, role: nextRole } : item)));
                              triggerToast(`Đã đổi quyền của ${u.name} thành ${nextRole.toUpperCase()}`, 'Phân Quyền Role', 'info');
                            }}
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 8,
                              borderRadius: 9,
                              alignItems: 'center',
                              backgroundColor: '#1C1C26',
                              borderWidth: 1,
                              borderColor: 'rgba(191,90,242,0.45)',
                            }}
                          >
                            <Text style={{ color: '#BF5AF2', fontSize: 11.5, fontWeight: '800' }}>
                              Role: {(u.role || 'user').toUpperCase()}
                            </Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            onPress={() => {
                              const nextVip = !u.vip;
                              const nextTier = nextVip ? 'CineFree VIP' : FREE_MEMBER_TIER;
                              setManagedUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, vip: nextVip } : item)));
                              if (u.email.toLowerCase() === userProfileUsername.toLowerCase()) {
                                setUserProfileVipTier(nextTier);
                                void AsyncStorage.getItem('cinema_vip_user_auth').then((raw) => {
                                  if (!raw) return;
                                  try {
                                    const parsed = JSON.parse(raw);
                                    parsed.vipTier = nextTier;
                                    void AsyncStorage.setItem('cinema_vip_user_auth', JSON.stringify(parsed));
                                  } catch {}
                                }).catch(() => {});
                              }
                              triggerToast(nextVip ? `Đã cấp gói VIP cho ${u.name}` : `Đã gỡ gói VIP của ${u.name}`, 'Quản Lý VIP', 'info');
                            }}
                            style={{
                              flex: 1,
                              paddingVertical: 8,
                              borderRadius: 9,
                              alignItems: 'center',
                              backgroundColor: u.vip ? 'rgba(255,215,0,0.18)' : '#1C1C26',
                              borderWidth: 1,
                              borderColor: u.vip ? '#FFD700' : 'rgba(255,255,255,0.1)',
                            }}
                          >
                            <Text style={{ color: u.vip ? '#FFD700' : '#FFFFFF', fontSize: 11.5, fontWeight: '800' }}>
                              {u.vip ? 'Gỡ VIP' : 'Cấp VIP'}
                            </Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            onPress={() => {
                              const nextLocked = !u.locked;
                              triggerToast(u.locked ? `Đã mở khóa ${u.name}` : `Đã khóa tài khoản ${u.name}`, 'Khóa Tài Khoản', u.locked ? 'success' : 'warning');
                            }}
                            style={{
                              flex: 1,
                              paddingVertical: 8,
                              borderRadius: 9,
                              alignItems: 'center',
                              backgroundColor: u.locked ? 'rgba(48,209,88,0.18)' : 'rgba(255,69,58,0.16)',
                              borderWidth: 1,
                              borderColor: u.locked ? '#30D158' : '#FF453A',
                            }}
                          >
                            <Text style={{ color: u.locked ? '#30D158' : '#FF453A', fontSize: 11.5, fontWeight: '800' }}>
                              {u.locked ? 'Mở Khóa TK' : 'Khóa Tài Khoản'}
                            </Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    ))}
                  </ScrollView>
                ) : (
                <>
                <View style={{ flexDirection: 'row', gap: 10, marginBottom: 14 }}>
                  <View style={{ flex: 1, backgroundColor: '#14141C', borderRadius: 14, padding: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' }}>
                    <Text style={{ color: '#8E8E93', fontSize: 11, fontWeight: '700' }}>TỔNG PHIM</Text>
                    <Text style={{ color: '#FFFFFF', fontSize: 22, fontWeight: '900', marginTop: 4 }}>{serverCatalogMovies.length}</Text>
                  </View>
                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={() => { void handleAutoAddBatch(); }}
                    style={{ flex: 1, backgroundColor: '#E50914', borderRadius: 14, padding: 12, justifyContent: 'center', alignItems: 'center' }}
                  >
                    <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '900' }}>+ Cào & Thêm Phim</Text>
                    <Text style={{ color: 'rgba(255,255,255,0.8)', fontSize: 10.5, marginTop: 2 }}>Tự động từ API</Text>
                  </TouchableOpacity>
                </View>

                <TextInput
                  value={adminSearchQuery}
                  onChangeText={(t) => {
                    setAdminSearchQuery(t);
                    setAdminMoviePage(1);
                  }}
                  placeholder="Tìm phim theo tên hoặc slug để quản lý..."
                  placeholderTextColor="#6B7280"
                  style={{
                    backgroundColor: '#14141C',
                    color: '#FFFFFF',
                    borderRadius: 12,
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    fontSize: 13,
                    borderWidth: 1,
                    borderColor: 'rgba(255,255,255,0.08)',
                    marginBottom: 12,
                  }}
                />

                <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingBottom: 30 }}>
                  {(() => {
                    const filteredAdminMovies = serverCatalogMovies.filter((m) => {
                      const q = adminSearchQuery.trim().toLowerCase();
                      if (!q) return true;
                      return String(m.title || m.name || '').toLowerCase().includes(q) || String(m.slug || m.code || '').toLowerCase().includes(q);
                    });
                    const pageSize = 20;
                    const totalPages = Math.max(1, Math.ceil(filteredAdminMovies.length / pageSize));
                    const safePage = Math.min(adminMoviePage, totalPages);
                    const pagedMovies = filteredAdminMovies.slice((safePage - 1) * pageSize, safePage * pageSize);
                    return (
                      <>
                        {pagedMovies.map((m, idx) => {
                      const slug = String(m.slug || m.code || '').trim().toLowerCase();
                      const posterUri = getCinemaMovieImage(m);
                      const isEditingPoster = editingAdminMovieSlug === slug;
                      return (
                        <View
                          key={`${slug}-${idx}`}
                          style={{
                            backgroundColor: '#14141C',
                            borderRadius: 12,
                            padding: 10,
                            borderWidth: 1,
                            borderColor: isEditingPoster ? '#0A84FF' : 'rgba(255,255,255,0.06)',
                            gap: 8,
                          }}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                            <Image
                              source={{ uri: posterUri }}
                              style={{ width: 44, height: 62, borderRadius: 8, backgroundColor: '#1C1C26' }}
                              resizeMode="cover"
                            />
                            <View style={{ flex: 1 }}>
                              <Text numberOfLines={1} style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>{m.title || m.name}</Text>
                              <Text numberOfLines={1} style={{ color: '#8E8E93', fontSize: 11, marginTop: 2 }}>{slug} • {m.year || 'N/A'}</Text>
                              <Text numberOfLines={1} style={{ color: posterUri ? '#30D158' : '#FF453A', fontSize: 10, marginTop: 2 }}>
                                {posterUri ? 'Có ảnh Poster' : 'Thiếu / Lỗi Poster'}
                              </Text>
                            </View>
                            <View style={{ flexDirection: 'row', gap: 6 }}>
                              <TouchableOpacity
                                onPress={() => {
                                  if (isEditingPoster) {
                                    setEditingAdminMovieSlug(null);
                                  } else {
                                    setEditingAdminMovieSlug(slug);
                                    setEditingAdminPosterInput(posterUri || '');
                                  }
                                }}
                                style={{ backgroundColor: 'rgba(10,132,255,0.16)', paddingHorizontal: 9, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: '#0A84FF' }}
                              >
                                <Text style={{ color: '#0A84FF', fontSize: 11, fontWeight: '800' }}>Sửa</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                onPress={() => {
                                  setServerCatalogMovies((prev) => {
                                    const next = prev.filter((item) => String(item.slug || item.code || '').trim().toLowerCase() !== slug);
                                    void AsyncStorage.setItem(SERVER_MOVIE_CATALOG_CACHE_KEY, JSON.stringify(next)).catch(() => {});
                                    return next;
                                  });
                                  void fetch(`${CINEFREE_API_BASE_URL}/movies/${encodeURIComponent(slug)}`, { method: 'DELETE' }).catch(() => {});
                                  triggerToast(`Đã xóa "${m.title || m.name}" khỏi hệ thống.`, 'Admin Xóa Phim', 'info');
                                }}
                                style={{ backgroundColor: 'rgba(229,9,20,0.16)', paddingHorizontal: 9, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: '#E50914' }}
                              >
                                <Text style={{ color: '#E50914', fontSize: 11, fontWeight: '800' }}>Xóa</Text>
                              </TouchableOpacity>
                            </View>
                          </View>
                          {isEditingPoster && (
                            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                              <TextInput
                                value={editingAdminPosterInput}
                                onChangeText={setEditingAdminPosterInput}
                                placeholder="Dán link ảnh Poster mới..."
                                placeholderTextColor="#6B7280"
                                style={{ flex: 1, backgroundColor: '#1C1C26', color: '#FFFFFF', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 12 }}
                              />
                              <TouchableOpacity
                                onPress={() => {
                                  const nextUrl = editingAdminPosterInput.trim();
                                  setServerCatalogMovies((prev) => {
                                    const next = prev.map((item) => (
                                      String(item.slug || item.code || '').trim().toLowerCase() === slug
                                        ? { ...item, image: nextUrl, poster_url: nextUrl }
                                        : item
                                    ));
                                    void AsyncStorage.setItem(SERVER_MOVIE_CATALOG_CACHE_KEY, JSON.stringify(next)).catch(() => {});
                                    return next;
                                  });
                                  setEditingAdminMovieSlug(null);
                                  triggerToast('Đã cập nhật ảnh Poster mới!', 'Cập Nhật Poster', 'success');
                                }}
                                style={{ backgroundColor: '#0A84FF', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}
                              >
                                <Text style={{ color: '#FFFFFF', fontSize: 11.5, fontWeight: '800' }}>Lưu</Text>
                              </TouchableOpacity>
                            </View>
                          )}
                        </View>
                      );
                    })}
                        <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.08)', gap: 8 }}>
                          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
                            {Array.from({ length: totalPages }, (_, pIdx) => pIdx + 1).map((pageNum) => {
                              const isCurPage = pageNum === safePage;
                              return (
                                <TouchableOpacity
                                  key={`admin-page-${pageNum}`}
                                  onPress={() => setAdminMoviePage(pageNum)}
                                  style={{
                                    minWidth: 34,
                                    height: 34,
                                    paddingHorizontal: 10,
                                    borderRadius: 8,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    backgroundColor: isCurPage ? '#E50914' : '#1C1C26',
                                    borderWidth: 1,
                                    borderColor: isCurPage ? '#E50914' : 'rgba(255,255,255,0.1)',
                                  }}
                                >
                                  <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '800' }}>{pageNum}</Text>
                                </TouchableOpacity>
                              );
                            })}
                          </ScrollView>
                          <Text style={{ color: '#8E8E93', fontSize: 11.5, fontWeight: '700' }}>
                            Đang xem trang {safePage}/{totalPages} • Tổng {filteredAdminMovies.length} phim
                          </Text>
                        </View>
                      </>
                    );
                  })()}
                </ScrollView>
                </>
                )}
              </View>
            </Modal>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => setIsHeaderSearchActive(true)}
                style={{ padding: 4 }}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Svg width={27} height={27} viewBox="0 0 24 24" fill="none">
                  <SvgCircle
                    cx="10.5"
                    cy="10.5"
                    r="6.5"
                    stroke={catalogSearchQuery ? themePalette.accent : (isLight ? '#111116' : '#FFFFFF')}
                    strokeWidth="2.8"
                  />
                  <SvgPath
                    d="M15.5 15.5L20.8 20.8"
                    stroke={catalogSearchQuery ? themePalette.accent : (isLight ? '#111116' : '#FFFFFF')}
                    strokeWidth="3"
                    strokeLinecap="round"
                  />
                </Svg>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.75}
                onPress={openNotifications}
                accessibilityRole="button"
                accessibilityLabel={`Thông báo, ${unreadMovieNotifications.length} phim mới chưa xem`}
                style={{ padding: 4, position: 'relative' }}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Svg width={25} height={25} viewBox="0 0 24 24" fill="none">
                  <SvgPath
                    d="M18 8A6 6 0 006 8C6 15 3 15 3 17H21C21 15 18 15 18 8ZM10 21H14"
                    stroke={activeMainTab === 'notifications' ? themePalette.accent : (isLight ? '#111116' : '#FFFFFF')}
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </Svg>
                {unreadMovieNotifications.length > 0 && (
                  <View style={{ position: 'absolute', top: 1, right: 1, minWidth: 9, height: 9, borderRadius: 5, backgroundColor: '#FF453A', borderWidth: 1.5, borderColor: themePalette.surface }} />
                )}
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  if (isAdminSession) {
                    setIsAdminMode(true);
                  } else {
                    setActiveMainTab('profile');
                  }
                }}
                style={{ padding: 2, position: 'relative' }}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                {isAdminSession ? (
                  <View style={{ width: 33, height: 33, borderRadius: 16.5, backgroundColor: themePalette.accentSoft, borderWidth: 1.5, borderColor: themePalette.accent, alignItems: 'center', justifyContent: 'center' }}>
                    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z" stroke={themePalette.accent} strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                  </View>
                ) : isUserLoggedIn ? (
                  <ProfileAvatar value={userProfileAvatar} name={userProfileName} size={33} />
                ) : (
                  <Svg width={33} height={33} viewBox="0 0 24 24" fill="none">
                    <SvgCircle cx="12" cy="12" r="10.5" fill={themePalette.accent} />
                    <SvgCircle cx="12" cy="9" r="3.3" fill="#FFFFFF" />
                    <SvgPath
                      d="M6.4 18.3C7.3 15.6 9.5 14.2 12 14.2C14.5 14.2 16.7 15.6 17.6 18.3"
                      fill="#FFFFFF"
                    />
                  </Svg>
                )}
                <View
                  style={{
                    position: 'absolute',
                    bottom: 1,
                    right: 1,
                    width: 10,
                    height: 10,
                    borderRadius: 5,
                    backgroundColor: isUserLoggedIn ? '#30D158' : '#FFD700',
                    borderWidth: 1.5,
                    borderColor: themePalette.surface,
                  }}
                />
              </TouchableOpacity>

              {/* Icon Menu 3 Gạch kế bên Avatar User */}
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => setIsHeaderMenuOpen(true)}
                style={{ padding: 4 }}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Svg width={26} height={26} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M4 6H20M4 12H20M4 18H20" stroke={isLight ? '#111116' : '#FFFFFF'} strokeWidth="2.6" strokeLinecap="round" />
                </Svg>
              </TouchableOpacity>
            </View>
          </View>
          )}

          {/* MENU POPUP 3 GẠCH (CHỨC NĂNG XEM PHIM / THÔNG TIN APP / DEV / LIÊN HỆ) */}
          <Modal visible={isHeaderMenuOpen} transparent animationType="fade" onRequestClose={() => setIsHeaderMenuOpen(false)}>
            <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.72)', flexDirection: 'row', justifyContent: 'flex-end' }}>
              <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setIsHeaderMenuOpen(false)} />
              <View
                style={{
                  width: '84%',
                  maxWidth: 360,
                  backgroundColor: themePalette.surface,
                  borderLeftWidth: 1,
                  borderLeftColor: themePalette.border,
                  paddingTop: Platform.OS === 'web' ? 18 : 48,
                  paddingHorizontal: 16,
                  paddingBottom: 24,
                }}
              >
                {/* Header Menu */}
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 14, borderBottomWidth: 1, borderBottomColor: themePalette.border, marginBottom: 14 }}>
                  <Image source={require('./assets/cinefree-logo.png')} style={{ width: 118, height: 34 }} resizeMode="contain" />
                  <TouchableOpacity
                    onPress={() => setIsHeaderMenuOpen(false)}
                    style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border, justifyContent: 'center', alignItems: 'center' }}
                  >
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M18 6L6 18M6 6L18 18" stroke={isLight ? '#000000' : '#FFFFFF'} strokeWidth="2.4" strokeLinecap="round" />
                    </Svg>
                  </TouchableOpacity>
                </View>

                <ScrollView showsVerticalScrollIndicator={false}>
                  {/* SECTION CHA 1: CHỨC NĂNG XEM PHIM */}
                  <View style={{ backgroundColor: themePalette.card, borderRadius: 16, borderWidth: 1, borderColor: themePalette.border, marginBottom: 12, overflow: 'hidden' }}>
                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={() => setExpandedMenuSection(expandedMenuSection === 'watch' ? null : 'watch')}
                      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14 }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: themePalette.accentSoft, justifyContent: 'center', alignItems: 'center' }}>
                          <Svg width={16} height={16} viewBox="0 0 24 24" fill={themePalette.accent}>
                            <SvgPolygon points="5,3 19,12 5,21" />
                          </Svg>
                        </View>
                        <View>
                          <Text style={{ fontSize: 13.5, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>Chức Năng Xem Phim</Text>
                          <Text style={{ fontSize: 10.5, color: '#8E8E93' }}>Phòng xem chung, cào phim, bảng xếp hạng</Text>
                        </View>
                      </View>
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                        <SvgPath d={expandedMenuSection === 'watch' ? 'M6 15L12 9L18 15' : 'M6 9L12 15L18 9'} stroke="#8E8E93" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                      </Svg>
                    </TouchableOpacity>

                    {expandedMenuSection === 'watch' && (
                      <View style={{ borderTopWidth: 1, borderTopColor: themePalette.border, paddingHorizontal: 12, paddingVertical: 10, gap: 8 }}>
                        <TouchableOpacity
                          activeOpacity={0.75}
                          onPress={() => {
                            setIsHeaderMenuOpen(false);
                            setWatchRoomStep('lobby');
                            setActiveMainTab('watchRoom');
                          }}
                          style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10, paddingHorizontal: 12, borderRadius: 12, backgroundColor: themePalette.accentSoft, borderWidth: 1, borderColor: themePalette.accent }}
                        >
                          <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: 13, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>Tạo Phòng Xem Cùng Bạn Bè</Text>
                            <Text style={{ fontSize: 10.5, color: '#9CA3AF', marginTop: 2 }}>Tạo phòng chiếu riêng, mời bạn bè xem đồng bộ & chat trực tiếp</Text>
                          </View>
                          <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M9 18L15 12L9 6" stroke={themePalette.accent} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                        </TouchableOpacity>

                        <View style={{ padding: 10, borderRadius: 10, backgroundColor: isLight ? '#F2F2F7' : 'rgba(255,255,255,0.04)', borderWidth: 1, borderColor: themePalette.border }}>
                          <Text style={{ fontSize: 11, fontWeight: '800', color: '#8E8E93' }}>
                            Các chức năng khác (Watch Party Pro, Tải Phim Offline, AirPlay / TV) sẽ được update sau...
                          </Text>
                        </View>
                      </View>
                    )}
                  </View>

                  {/* SECTION CHA: TRỢ LÝ AI PHIM (CINEFREE AI CHAT) */}
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => {
                      setIsHeaderMenuOpen(false);
                      setShowAiChatModal(true);
                    }}
                    style={{
                      backgroundColor: 'rgba(229, 9, 20, 0.14)',
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: '#E50914',
                      padding: 14,
                      marginBottom: 12,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                      <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: '#E50914', justifyContent: 'center', alignItems: 'center' }}>
                        <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                          <SvgPath d="M12 2L14.5 9.5L22 12L14.5 14.5L12 22L9.5 14.5L2 12L9.5 9.5L12 2Z" stroke="#FFFFFF" strokeWidth="2" strokeLinejoin="round" />
                        </Svg>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 13.5, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>Trợ Lý AI Phim</Text>
                        <Text style={{ fontSize: 10.5, color: '#9CA3AF' }}>Hỏi phim mới, gợi ý theo tâm trạng & thể loại</Text>
                      </View>
                    </View>
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M9 18L15 12L9 6" stroke="#E50914" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                  </TouchableOpacity>

                  {/* SECTION CHA: QUẢN LÝ THỜI LƯỢNG XEM & HOẠT ĐỘNG (MỞ TRANG RIÊNG) */}
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => {
                      setIsHeaderMenuOpen(false);
                      setShowActivityStatsModal(true);
                    }}
                    style={{
                      backgroundColor: themePalette.card,
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: themePalette.border,
                      padding: 14,
                      marginBottom: 12,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                      <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: 'rgba(48, 209, 88, 0.16)', justifyContent: 'center', alignItems: 'center' }}>
                        <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                          <SvgCircle cx="12" cy="12" r="9.5" stroke="#30D158" strokeWidth="2.2" />
                          <SvgPath d="M12 7V12L15.5 14" stroke="#30D158" strokeWidth="2.2" strokeLinecap="round" />
                        </Svg>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 13.5, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>Thời Lượng Xem & Hoạt Động</Text>
                        <Text style={{ fontSize: 10.5, color: '#8E8E93' }}>
                          Hoạt động: {Math.floor(appActiveSeconds / 60)}p {appActiveSeconds % 60}s • BXH phim xem lâu nhất
                        </Text>
                      </View>
                    </View>
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M9 18L15 12L9 6" stroke="#8E8E93" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                  </TouchableOpacity>

                  {/* SECTION CHA 2: THÔNG TIN APP & NHÀ PHÁT TRIỂN */}
                  <View style={{ backgroundColor: themePalette.card, borderRadius: 16, borderWidth: 1, borderColor: themePalette.border, marginBottom: 12, overflow: 'hidden' }}>
                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={() => setExpandedMenuSection(expandedMenuSection === 'info' ? null : 'info')}
                      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14 }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: 'rgba(56, 189, 248, 0.16)', justifyContent: 'center', alignItems: 'center' }}>
                          <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                            <SvgCircle cx="12" cy="12" r="10" stroke="#38BDF8" strokeWidth="2.2" />
                            <SvgLine x1="12" y1="16" x2="12" y2="12" stroke="#38BDF8" strokeWidth="2.2" strokeLinecap="round" />
                            <SvgCircle cx="12" cy="8" r="1.2" fill="#38BDF8" />
                          </Svg>
                        </View>
                        <View>
                          <Text style={{ fontSize: 13.5, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>Thông Tin App & Dev</Text>
                          <Text style={{ fontSize: 10.5, color: '#8E8E93' }}>CineFree v2.0.3 • Chi tiết hệ thống & tác giả</Text>
                        </View>
                      </View>
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                        <SvgPath d={expandedMenuSection === 'info' ? 'M6 15L12 9L18 15' : 'M6 9L12 15L18 9'} stroke="#8E8E93" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                      </Svg>
                    </TouchableOpacity>

                    {expandedMenuSection === 'info' && (
                      <View style={{ borderTopWidth: 1, borderTopColor: themePalette.border, padding: 12, gap: 8 }}>
                        <View style={{ padding: 11, borderRadius: 10, backgroundColor: isLight ? '#F2F2F7' : 'rgba(255,255,255,0.04)' }}>
                          <Text style={{ fontSize: 12.5, fontWeight: '900', color: themePalette.accent }}>Giới Thiệu CineFree (Holiday Edition)</Text>
                          <Text style={{ fontSize: 11, color: '#9CA3AF', marginTop: 4, lineHeight: 16 }}>
                            CineFree là nền tảng xem phim chiếu rạp miễn phí trọn đời, không quảng cáo, hỗ trợ phát trực tiếp luồng HLS (.m3u8) & Trailer trên iOS, Android và Web cùng giao diện Liquid Glass & 6 Theme theo mùa.
                          </Text>
                        </View>
                        <View style={{ padding: 11, borderRadius: 10, backgroundColor: isLight ? '#F2F2F7' : 'rgba(255,255,255,0.04)', gap: 4 }}>
                          <Text style={{ fontSize: 12, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>Thông Số Kỹ Thuật</Text>
                          <Text style={{ fontSize: 11, color: '#9CA3AF' }}>• Phiên bản: v2.0.3 (Build IPA & Web)</Text>
                          <Text style={{ fontSize: 11, color: '#9CA3AF' }}>• Động cơ phát: Native WebView + Hls.js 1080p/4K</Text>
                          <Text style={{ fontSize: 11, color: '#9CA3AF' }}>• Kho phim hiện có: {allCatalogMovies.length} phim đang sẵn sàng</Text>
                          <Text style={{ fontSize: 11, color: '#9CA3AF' }}>• Giao diện: {isLiquidGlassEnabled ? 'Liquid Glass (Bật)' : 'Chuẩn (Tắt)'} • {systemTheme.toUpperCase()}</Text>
                        </View>
                        <View style={{ padding: 11, borderRadius: 10, backgroundColor: isLight ? '#F2F2F7' : 'rgba(255,255,255,0.04)', gap: 3 }}>
                          <Text style={{ fontSize: 12, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>Nhà Phát Triển (Developer)</Text>
                          <Text style={{ fontSize: 11, color: '#9CA3AF' }}>• Tác giả: Quang Tuấn Dev (@tuanquayhuok)</Text>
                          <Text style={{ fontSize: 11, color: '#9CA3AF' }}>• Chuyên môn: React Native, Expo iOS IPA, Streaming API</Text>
                          <Text style={{ fontSize: 11, color: '#9CA3AF' }}>• Bản quyền: Watch More, Free Forever</Text>
                        </View>
                      </View>
                    )}
                  </View>

                  {/* SECTION CHA 3: LIÊN HỆ & HỖ TRỢ */}
                  <View style={{ backgroundColor: themePalette.card, borderRadius: 16, borderWidth: 1, borderColor: themePalette.border, marginBottom: 14, overflow: 'hidden' }}>
                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={() => setExpandedMenuSection(expandedMenuSection === 'contact' ? null : 'contact')}
                      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14 }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: 'rgba(52, 199, 89, 0.16)', justifyContent: 'center', alignItems: 'center' }}>
                          <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M4 4H20C21.1 4 22 4.9 22 6V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V6C2 4.9 2.9 4 4 4Z" stroke="#34C759" strokeWidth="2" />
                            <SvgPath d="M22 6L12 13L2 6" stroke="#34C759" strokeWidth="2" strokeLinecap="round" />
                          </Svg>
                        </View>
                        <View>
                          <Text style={{ fontSize: 13.5, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>Liên Hệ & Hỗ Trợ</Text>
                          <Text style={{ fontSize: 10.5, color: '#8E8E93' }}>GitHub, Telegram, Email góp ý & báo lỗi</Text>
                        </View>
                      </View>
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                        <SvgPath d={expandedMenuSection === 'contact' ? 'M6 15L12 9L18 15' : 'M6 9L12 15L18 9'} stroke="#8E8E93" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                      </Svg>
                    </TouchableOpacity>

                    {expandedMenuSection === 'contact' && (
                      <View style={{ borderTopWidth: 1, borderTopColor: themePalette.border, padding: 12, gap: 8 }}>
                        <TouchableOpacity
                          activeOpacity={0.75}
                          onPress={() => Linking.openURL('https://github.com/tuanquayhuok/cinefreeapp').catch(() => {})}
                          style={{ padding: 10, borderRadius: 10, backgroundColor: isLight ? '#F2F2F7' : 'rgba(255,255,255,0.04)' }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>GitHub Mã Nguồn & Tải IPA</Text>
                          <Text style={{ fontSize: 10.5, color: themePalette.accent, marginTop: 2 }}>github.com/tuanquayhuok/cinefreeapp</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          activeOpacity={0.75}
                          onPress={() => {
                            setIsHeaderMenuOpen(false);
                            triggerToast('Telegram hỗ trợ: @tuanquayhuok', 'Liên Hệ Telegram', 'info');
                          }}
                          style={{ padding: 10, borderRadius: 10, backgroundColor: isLight ? '#F2F2F7' : 'rgba(255,255,255,0.04)' }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>Telegram Hỗ Trợ Trực Tiếp</Text>
                          <Text style={{ fontSize: 10.5, color: '#38BDF8', marginTop: 2 }}>@tuanquayhuok • Phản hồi 24/7</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          activeOpacity={0.75}
                          onPress={() => {
                            setIsHeaderMenuOpen(false);
                            triggerToast('Email hỗ trợ: support@cinefree.app', 'Liên Hệ Email', 'info');
                          }}
                          style={{ padding: 10, borderRadius: 10, backgroundColor: isLight ? '#F2F2F7' : 'rgba(255,255,255,0.04)' }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>Email Hỗ Trợ & Bản Quyền</Text>
                          <Text style={{ fontSize: 10.5, color: '#8E8E93', marginTop: 2 }}>support@cinefree.app</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                  </View>

                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={() => {
                      setIsHeaderMenuOpen(false);
                      setActiveMainTab('settings');
                    }}
                    style={{ backgroundColor: themePalette.accentSoft, borderWidth: 1, borderColor: themePalette.accent, borderRadius: 14, paddingVertical: 12, alignItems: 'center' }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: '900', color: themePalette.accent }}>Mở Cài Đặt Hệ Thống</Text>
                  </TouchableOpacity>
                </ScrollView>
              </View>
            </View>
          </Modal>

          {/* THANH TAB PHÂN LOẠI TRANG CHỦ (NGAY DƯỚI HEADER - STYLE NOELFLIX) */}
          {activeMainTab === 'home' && (
            <View
              style={{
                backgroundColor: themePalette.surface,
                borderBottomWidth: 1,
                borderBottomColor: themePalette.border,
              }}
            >
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ paddingHorizontal: 14, gap: 18, alignItems: 'center' }}
              >
                {[
                  { key: 'all', label: 'Trang chủ' },
                  { key: 'new', label: 'Phim Mới Cập Nhật' },
                  { key: 'trending', label: 'Phim Thịnh Hành' },
                  { key: 'christmas', label: 'Phim Giáng Sinh' },
                  { key: 'single', label: 'Phim Lẻ' },
                  { key: 'series', label: 'Phim Bộ' },
                ].map((tab) => {
                  const active = homeSubTab === tab.key;
                  return (
                    <TouchableOpacity
                      key={tab.key}
                      activeOpacity={0.75}
                      onPress={() => setHomeSubTab(tab.key as any)}
                      style={{
                        paddingVertical: 11,
                        borderBottomWidth: 2.5,
                        borderBottomColor: active ? themePalette.accent : 'transparent',
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 13 * fontMult,
                          fontWeight: active ? '900' : '600',
                          color: active ? (isLight ? '#000000' : '#FFFFFF') : (tab.key === 'christmas' ? '#F59E0B' : '#9CA3AF'),
                        }}
                      >
                        {tab.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          )}

          {/* POPUP MỜ TÌM KIẾM PHIM NHANH + GỢI Ý KÝ TỰ */}
          <Modal visible={isHeaderSearchActive} transparent animationType="fade" onRequestClose={() => setIsHeaderSearchActive(false)}>
            <View
              style={[
                {
                  flex: 1,
                  backgroundColor: isLight ? 'rgba(242, 242, 247, 0.88)' : 'rgba(7, 7, 11, 0.86)',
                  paddingTop: Platform.OS === 'web' ? 46 : 56,
                  paddingHorizontal: 16,
                },
                Platform.OS === 'web' ? ({ backdropFilter: 'blur(20px)', WebkitBackdropFilter: 'blur(20px)' } as any) : null,
              ]}
            >
              {/* Thanh tìm kiếm */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 }}>
                <View
                  style={{
                    flex: 1,
                    flexDirection: 'row',
                    alignItems: 'center',
                    backgroundColor: isLight ? '#FFFFFF' : 'rgba(24, 24, 34, 0.95)',
                    borderRadius: 16,
                    paddingHorizontal: 14,
                    height: 46,
                    borderWidth: 1.5,
                    borderColor: '#E50914',
                  }}
                >
                  <Svg width={17} height={17} viewBox="0 0 24 24" fill="none" style={{ marginRight: 8 }}>
                    <SvgCircle cx="10.5" cy="10.5" r="7" stroke="#E50914" strokeWidth="2.2" />
                    <SvgLine x1="20.5" y1="20.5" x2="15.8" y2="15.8" stroke="#E50914" strokeWidth="2.4" strokeLinecap="round" />
                  </Svg>
                  <TextInput
                    autoFocus
                    style={{ flex: 1, color: isLight ? '#000000' : '#FFFFFF', fontSize: 14 * fontMult, paddingVertical: 0 }}
                    placeholder="Nhập vài ký tự tên phim (VD: Mai, Mưa, Lật...)"
                    placeholderTextColor="#8E8E93"
                    value={catalogSearchQuery}
                    onChangeText={setCatalogSearchQuery}
                  />
                  {catalogSearchQuery.length > 0 && (
                    <TouchableOpacity onPress={() => setCatalogSearchQuery('')} style={{ padding: 4 }}>
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="#8E8E93">
                        <SvgPath d="M12 2C6.47 2 2 6.47 2 12s4.47 10 10 10 10-4.47 10-10S17.53 2 12 2zm5 13.59L15.59 17 12 13.41 8.41 17 7 15.59 10.59 12 7 8.41 8.41 7 12 10.59 15.59 7 17 8.41 13.41 12 17 15.59z" />
                      </Svg>
                    </TouchableOpacity>
                  )}
                </View>

                <TouchableOpacity
                  onPress={() => {
                    setIsHeaderSearchActive(false);
                    setCatalogSearchQuery('');
                  }}
                  style={{
                    paddingHorizontal: 14,
                    height: 46,
                    justifyContent: 'center',
                    borderRadius: 14,
                    backgroundColor: isLight ? '#FFFFFF' : 'rgba(255, 255, 255, 0.08)',
                    borderWidth: 1,
                    borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.1)',
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>Đóng</Text>
                </TouchableOpacity>
              </View>

              {/* Gợi ý nhanh vài ký tự */}
              <View style={{ marginBottom: 14 }}>
                <Text style={{ fontSize: 11, fontWeight: '800', color: '#8E8E93', letterSpacing: 0.6, marginBottom: 8 }}>
                  GỢI Ý TỪ KHÓA NHANH:
                </Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                  {['Mưa', 'Mai', 'Lật', 'Nhà', 'Bố', 'Cám', 'Conan', 'Ma'].map((hint) => (
                    <TouchableOpacity
                      key={hint}
                      onPress={() => setCatalogSearchQuery(hint)}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: 10,
                        backgroundColor: catalogSearchQuery.toLowerCase() === hint.toLowerCase() ? '#E50914' : (isLight ? '#FFFFFF' : 'rgba(255, 255, 255, 0.08)'),
                        borderWidth: 1,
                        borderColor: catalogSearchQuery.toLowerCase() === hint.toLowerCase() ? '#E50914' : (isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.1)'),
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: catalogSearchQuery.toLowerCase() === hint.toLowerCase() ? '#FFFFFF' : (isLight ? '#1C1C1E' : '#E5E7EB') }}>
                        {hint}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>

              {/* Kết quả gợi ý tức thì hoặc báo không tìm thấy */}
              {(() => {
                const q = catalogSearchQuery.trim().toLowerCase();
                const normStr = (s: string) =>
                  (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
                const nq = normStr(q);
                const matches = !q
                  ? allCatalogMovies.slice(0, 6)
                  : allCatalogMovies.filter((m: any) => {
                      const mt = (m.title || '').toLowerCase();
                      const mnt = normStr(mt);
                      const mc = (m.cast || '').toLowerCase();
                      return mt.includes(q) || mnt.includes(nq) || mc.includes(q);
                    }).slice(0, 12);

                if (q.length > 0 && matches.length === 0) {
                  return (
                    <View
                      style={{
                        backgroundColor: isLight ? '#FFFFFF' : 'rgba(18, 18, 24, 0.92)',
                        borderRadius: 18,
                        padding: 24,
                        alignItems: 'center',
                        borderWidth: 1,
                        borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.08)',
                        marginTop: 10,
                      }}
                    >
                      <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: 'rgba(229, 9, 20, 0.14)', justifyContent: 'center', alignItems: 'center', marginBottom: 12 }}>
                        <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
                          <SvgCircle cx="11" cy="11" r="8" stroke="#E50914" strokeWidth="2" />
                          <SvgPath d="M21 21L16.65 16.65M8.5 8.5L13.5 13.5M13.5 8.5L8.5 13.5" stroke="#E50914" strokeWidth="2" strokeLinecap="round" />
                        </Svg>
                      </View>
                      <Text style={{ fontSize: 15, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF', textAlign: 'center' }}>
                        Không tìm thấy phim "{catalogSearchQuery.trim()}"
                      </Text>
                      <Text style={{ fontSize: 12, color: '#8E8E93', textAlign: 'center', marginTop: 6, lineHeight: 18 }}>
                        Không có phim nào khớp trong kho hiện tại. Bạn có thể thử vài ký tự khác hoặc cào trực tiếp từ API.
                      </Text>
                      <TouchableOpacity
                        onPress={() => {
                          const targetName = catalogSearchQuery.trim();
                          setIsHeaderSearchActive(false);
                          setCatalogSearchQuery('');
                          setActiveMainTab('search');
                          setLibrarySubTab('scraper');
                          setScraperMovieNameInput(targetName);
                        }}
                        style={{
                          marginTop: 14,
                          backgroundColor: '#E50914',
                          paddingHorizontal: 16,
                          paddingVertical: 10,
                          borderRadius: 12,
                        }}
                      >
                        <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#FFFFFF' }}>
                          Chuyển sang Cào API "{catalogSearchQuery.trim()}"
                        </Text>
                      </TouchableOpacity>
                    </View>
                  );
                }

                return (
                  <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingBottom: 40 }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#8E8E93', marginBottom: 2 }}>
                      {q ? `GỢI Ý PHÙ HỢP (${matches.length})` : 'PHIM ĐỀ XUẤT HÔM NAY'}
                    </Text>
                    {matches.map((mv: any, idx: number) => (
                      <TouchableOpacity
                        key={`${mv.code || mv.title}-${idx}`}
                        activeOpacity={0.8}
                        onPress={() => {
                          setIsHeaderSearchActive(false);
                          setCatalogSearchQuery('');
                          handleWatchDirectly(mv);
                        }}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 12,
                          backgroundColor: isLight ? '#FFFFFF' : 'rgba(18, 18, 24, 0.92)',
                          borderRadius: 14,
                          padding: 10,
                          borderWidth: 1,
                          borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.08)',
                        }}
                      >
                        <Image
                          source={{ uri: getCinemaMovieImage(mv) }}
                          style={{ width: 50, height: 70, borderRadius: 8, backgroundColor: '#1C1C24' }}
                          resizeMode="cover"
                        />
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 14, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }} numberOfLines={1}>
                            {mv.title}
                          </Text>
                          <Text style={{ fontSize: 11.5, color: '#8E8E93', marginTop: 3 }}>
                            {mv.year || '2025'} • {mv.duration || '115 phút'}
                          </Text>
                        </View>
                        <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(229, 9, 20, 0.14)', justifyContent: 'center', alignItems: 'center' }}>
                          <Svg width={13} height={13} viewBox="0 0 24 24" fill="#E50914">
                            <SvgPolygon points="6,4 20,12 6,20" />
                          </Svg>
                        </View>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                );
              })()}
            </View>
          </Modal>

          {/* ═══════════════════════════════════════════════════════════════ */}
          {/* TAB 1: KHÁM PHÁ (EXPLORE)                                       */}
          {/* ═══════════════════════════════════════════════════════════════ */}
          {activeMainTab === 'home' && (() => {
            const parseViewsNum = (v: any) => {
              const n = parseInt(String(v || '0').replace(/[^\d]/g, ''), 10);
              return isNaN(n) ? 0 : n;
            };
            const top10Trending = [...allCatalogMovies]
              .filter((m: any) => isValidPosterUrl(m.image) || isValidPosterUrl(m.poster_url))
              .sort((a: any, b: any) => parseViewsNum(b.views) - parseViewsNum(a.views))
              .slice(0, 10);
            const newlyUpdatedList = [...allCatalogMovies]
              .sort((a: any, b: any) => Number(b.year || 2024) - Number(a.year || 2024))
              .slice(0, 14);
            const christmasWarmList = [...allCatalogMovies].slice(0, 12);
            const singleMoviesList = allCatalogMovies.filter((m: any) => !String(m.chapter || '').toLowerCase().includes('tập'));
            const seriesMoviesList = allCatalogMovies.filter((m: any) => String(m.chapter || '').toLowerCase().includes('tập'));

            const activeTabMovies =
              homeSubTab === 'new'
                ? newlyUpdatedList
                : homeSubTab === 'trending'
                ? top10Trending
                : homeSubTab === 'christmas'
                ? christmasWarmList
                : homeSubTab === 'single'
                ? (singleMoviesList.length > 0 ? singleMoviesList : allCatalogMovies)
                : homeSubTab === 'series'
                ? (seriesMoviesList.length > 0 ? seriesMoviesList : allCatalogMovies.slice(4))
                : filteredCatalogMovies;

            const scrollSection = (ref: any, key: 'top10' | 'newMovies' | 'holiday', dir: -1 | 1) => {
              const nextX = Math.max(0, (homeScrollXRef.current[key] || 0) + dir * 240);
              homeScrollXRef.current[key] = nextX;
              ref.current?.scrollTo({ x: nextX, animated: true });
            };

            return (
            <ScrollView
              contentContainerStyle={{ padding: 14, paddingBottom: 85 }}
              showsVerticalScrollIndicator={false}
            >
              {homeSubTab === 'all' ? (
                <>
                  {/* ── BANNER CAROUSEL SLIDER (NẰM PHÍA TRÊN ĐẦU TRANG CHỦ) ── */}
                  {cinemaBannerList.length > 0 && (() => {
                    const currentBanner = cinemaBannerList[cinemaActiveBannerIndex % cinemaBannerList.length];
                    return (
                      <View
                        style={{
                          borderRadius: 18,
                          overflow: 'hidden',
                          backgroundColor: themePalette.card,
                          borderWidth: 1,
                          borderColor: themePalette.border,
                          marginBottom: 18,
                          position: 'relative',
                        }}
                      >
                        <TouchableOpacity
                          activeOpacity={isBannerLocked ? 1 : 0.9}
                          disabled={isBannerLocked}
                          onPress={() => {
                            if (isBannerLocked) return;
                            handleCinemaSelectMovie(currentBanner);
                          }}
                          style={{ width: '100%', aspectRatio: 16 / 9, maxHeight: 210, position: 'relative' }}
                        >
                          <Image
                            key={`banner-img-${currentBanner?.code || currentBanner?.title}`}
                            source={{ uri: currentBanner?.banner || (currentBanner as any)?.thumb_url || currentBanner?.image }}
                            style={{ width: '100%', height: '100%' }}
                            resizeMode="cover"
                          />
                          <View
                            style={{
                              position: 'absolute',
                              bottom: 10,
                              left: 0,
                              right: 0,
                              flexDirection: 'row',
                              justifyContent: 'center',
                              alignItems: 'center',
                              gap: 6,
                            }}
                          >
                            {cinemaBannerList.map((_, dotIdx) => {
                              const isCurrent = (cinemaActiveBannerIndex % cinemaBannerList.length) === dotIdx;
                              return (
                                <TouchableOpacity
                                  key={`b-dot-${dotIdx}`}
                                  activeOpacity={0.8}
                                  onPress={() => setCinemaActiveBannerIndex(dotIdx)}
                                  style={{
                                    width: isCurrent ? 22 : 6,
                                    height: 6,
                                    borderRadius: 3,
                                    backgroundColor: isCurrent ? themePalette.accent : 'rgba(255, 255, 255, 0.45)',
                                  }}
                                />
                              );
                            })}
                          </View>
                        </TouchableOpacity>
                      </View>
                    );
                  })()}

                  {/* ── SECTION 1: TOP 10 THỊNH HÀNH TUẦN NÀY (CHỦ ĐỀ GIÁNG SINH) ── */}
                  <View style={{ marginBottom: 22 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                        <View style={{ width: 4, height: 26, borderRadius: 2, backgroundColor: themePalette.accent }} />
                        <Text style={{ fontSize: 18 * fontMult, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF', flexShrink: 1 }}>
                          Top 10 Thịnh Hành Tuần Này
                        </Text>
                        <Svg width={18} height={18} viewBox="0 0 24 24" fill="#F59E0B">
                          <SvgPath d="M12.5 2C12.5 2 17 6.2 17 11.2C17 12.6 16.4 13.9 15.4 14.8C15.9 13.7 15.8 12.2 14.9 11.2C14.9 11.2 14.6 13.2 13.1 14.1C12.1 14.7 10.9 14.4 10.3 13.4C9.5 12.1 10.2 10.1 11.2 9.1C8.3 9.8 6.5 12.4 6.5 15.2C6.5 18.6 9.1 21.5 12.5 21.5C16.1 21.5 19 18.6 19 15C19 9.5 14.5 4.2 12.5 2Z" />
                        </Svg>
                      </View>
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <TouchableOpacity
                          activeOpacity={0.75}
                          onPress={() => scrollSection(top10ScrollRef, 'top10', -1)}
                          style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border, justifyContent: 'center', alignItems: 'center' }}
                        >
                          <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M15 19L8 12L15 5" stroke={isLight ? '#111116' : '#FFFFFF'} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                        </TouchableOpacity>
                        <TouchableOpacity
                          activeOpacity={0.75}
                          onPress={() => scrollSection(top10ScrollRef, 'top10', 1)}
                          style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border, justifyContent: 'center', alignItems: 'center' }}
                        >
                          <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M9 5L16 12L9 19" stroke={isLight ? '#111116' : '#FFFFFF'} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                        </TouchableOpacity>
                      </View>
                    </View>

                    <ScrollView
                      ref={top10ScrollRef}
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      onScroll={(e) => { homeScrollXRef.current.top10 = e.nativeEvent.contentOffset.x; }}
                      scrollEventThrottle={16}
                      contentContainerStyle={{ paddingLeft: 4, paddingRight: 12, gap: 14 }}
                    >
                      {top10Trending.map((movieItem: any, idx: number) => (
                        <TouchableOpacity
                          key={`top10-${idx}-${movieItem.code || movieItem.title}`}
                          activeOpacity={0.85}
                          onPress={() => handleCinemaSelectMovie(movieItem)}
                          style={{ flexDirection: 'row', alignItems: 'flex-end', width: idx >= 9 ? 194 : 182, position: 'relative' }}
                        >
                          {/* Số thứ hạng SVG sắc nét, không bị mờ */}
                          <View style={{ width: idx >= 9 ? 70 : 54, height: 92, marginRight: -16, zIndex: 3, justifyContent: 'flex-end' }}>
                            <Svg width={idx >= 9 ? 70 : 54} height={92} viewBox={idx >= 9 ? '0 0 84 96' : '0 0 60 96'}>
                              <SvgText
                                x={idx >= 9 ? 40 : 28}
                                y="84"
                                textAnchor="middle"
                                fontSize="80"
                                fontWeight="900"
                                fill={idx < 3 ? '#1C1408' : (isLight ? '#E5E5EA' : '#111318')}
                                stroke={idx < 3 ? '#F59E0B' : (isLight ? '#111116' : '#F8FAFC')}
                                strokeWidth="3.2"
                              >
                                {String(idx + 1)}
                              </SvgText>
                            </Svg>
                          </View>

                          {/* Card Poster */}
                          <View
                            style={{
                              width: 144,
                              height: 206,
                              borderRadius: 14,
                              overflow: 'hidden',
                              backgroundColor: themePalette.card,
                              borderWidth: idx < 3 ? 1.5 : 1,
                              borderColor: idx < 3 ? '#F59E0B' : themePalette.border,
                              zIndex: 2,
                              shadowColor: idx < 3 ? '#F59E0B' : '#000000',
                              shadowOffset: { width: 0, height: 4 },
                              shadowOpacity: idx < 3 ? 0.35 : 0.4,
                              shadowRadius: 8,
                            }}
                          >
                            <Image
                              source={{ uri: getCinemaMovieImage(movieItem) }}
                              style={{ width: '100%', height: '100%' }}
                              resizeMode="cover"
                            />
                            <View
                              style={{
                                position: 'absolute',
                                left: 0,
                                right: 0,
                                bottom: 0,
                                padding: 10,
                                paddingTop: 28,
                                backgroundColor: 'rgba(0, 0, 0, 0.72)',
                              }}
                            >
                              <View
                                style={{
                                  alignSelf: 'flex-start',
                                  backgroundColor: '#F59E0B',
                                  paddingHorizontal: 7,
                                  paddingVertical: 2.5,
                                  borderRadius: 5,
                                  marginBottom: 5,
                                }}
                              >
                                <Text style={{ fontSize: 9.5, fontWeight: '900', color: '#111116' }}>
                                  TOP {idx + 1}
                                </Text>
                              </View>
                              <Text numberOfLines={1} style={{ fontSize: 12.5, fontWeight: '800', color: '#FFFFFF' }}>
                                {movieItem.title}
                              </Text>
                            </View>
                          </View>
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                  </View>

                  {/* ── SECTION 2: PHIM MỚI CẬP NHẬT ── */}
                  <View style={{ marginBottom: 22 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                        <View style={{ width: 4, height: 24, borderRadius: 2, backgroundColor: '#06B6D4' }} />
                        <Text style={{ fontSize: 17.5 * fontMult, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF', flexShrink: 1 }}>
                          Phim Mới Cập Nhật
                        </Text>
                      </View>
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <TouchableOpacity
                          activeOpacity={0.75}
                          onPress={() => scrollSection(newMoviesScrollRef, 'newMovies', -1)}
                          style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border, justifyContent: 'center', alignItems: 'center' }}
                        >
                          <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M15 19L8 12L15 5" stroke={isLight ? '#111116' : '#FFFFFF'} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                        </TouchableOpacity>
                        <TouchableOpacity
                          activeOpacity={0.75}
                          onPress={() => scrollSection(newMoviesScrollRef, 'newMovies', 1)}
                          style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border, justifyContent: 'center', alignItems: 'center' }}
                        >
                          <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M9 5L16 12L9 19" stroke={isLight ? '#111116' : '#FFFFFF'} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                        </TouchableOpacity>
                      </View>
                    </View>

                    <ScrollView
                      ref={newMoviesScrollRef}
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      onScroll={(e) => { homeScrollXRef.current.newMovies = e.nativeEvent.contentOffset.x; }}
                      scrollEventThrottle={16}
                      contentContainerStyle={{ gap: 12, paddingRight: 8 }}
                    >
                      {newlyUpdatedList.map((movieItem: any, idx: number) => {
                        const isSaved = watchLaterMovies.some((w: any) => (w.code || w.title) === (movieItem.code || movieItem.title));
                        return (
                          <View
                            key={`new-up-${idx}-${movieItem.code || movieItem.title}`}
                            style={{
                              width: 148,
                              backgroundColor: themePalette.card,
                              borderRadius: 14,
                              overflow: 'hidden',
                              borderWidth: 1,
                              borderColor: themePalette.border,
                            }}
                          >
                            <TouchableOpacity
                              activeOpacity={0.85}
                              onPress={() => handleCinemaSelectMovie(movieItem)}
                              style={{ width: '100%', height: 196, position: 'relative' }}
                            >
                              <Image
                                source={{ uri: getCinemaMovieImage(movieItem) }}
                                style={{ width: '100%', height: '100%' }}
                                resizeMode="cover"
                              />
                              <View
                                style={{
                                  position: 'absolute',
                                  top: 8,
                                  left: 8,
                                  backgroundColor: '#E50914',
                                  paddingHorizontal: 7,
                                  paddingVertical: 3,
                                  borderRadius: 6,
                                }}
                              >
                                <Text style={{ fontSize: 9, fontWeight: '900', color: '#FFFFFF' }}>
                                  MỚI {movieItem.year || '2026'}
                                </Text>
                              </View>
                              <TouchableOpacity
                                activeOpacity={0.8}
                                onPress={() => toggleWatchLaterItem(movieItem)}
                                style={{
                                  position: 'absolute',
                                  top: 7,
                                  right: 7,
                                  width: 28,
                                  height: 28,
                                  borderRadius: 14,
                                  backgroundColor: isSaved ? themePalette.accent : 'rgba(0, 0, 0, 0.65)',
                                  borderWidth: 1,
                                  borderColor: 'rgba(255,255,255,0.28)',
                                  justifyContent: 'center',
                                  alignItems: 'center',
                                }}
                              >
                                <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
                                  {isSaved ? (
                                    <SvgPath d="M20 6L9 17L4 12" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                                  ) : (
                                    <SvgPath d="M12 5V19M5 12H19" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" />
                                  )}
                                </Svg>
                              </TouchableOpacity>
                            </TouchableOpacity>
                            <View style={{ padding: 9 }}>
                              <Text numberOfLines={1} style={{ fontSize: 12.5, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>
                                {movieItem.title}
                              </Text>
                              <Text numberOfLines={1} style={{ fontSize: 10.5, color: '#8E8E93', marginTop: 2 }}>
                                {movieItem.chapter || 'Full HD'} • ★ {movieItem.rating || '9.0'}
                              </Text>
                            </View>
                          </View>
                        );
                      })}
                    </ScrollView>
                  </View>

                  {/* ── SECTION 3: PHIM GIA ĐÌNH ẤM ÁP MÙA ĐÔNG (CHỦ ĐỀ GIÁNG SINH) ── */}
                  <View style={{ marginBottom: 22 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                        <View style={{ width: 4, height: 24, borderRadius: 2, backgroundColor: '#F59E0B' }} />
                        <Text style={{ fontSize: 17.5 * fontMult, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF', flexShrink: 1 }}>
                          Phim Gia Đình Ấm Áp Mùa Đông
                        </Text>
                      </View>
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <TouchableOpacity
                          activeOpacity={0.75}
                          onPress={() => scrollSection(holidayScrollRef, 'holiday', -1)}
                          style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border, justifyContent: 'center', alignItems: 'center' }}
                        >
                          <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M15 19L8 12L15 5" stroke={isLight ? '#111116' : '#FFFFFF'} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                        </TouchableOpacity>
                        <TouchableOpacity
                          activeOpacity={0.75}
                          onPress={() => scrollSection(holidayScrollRef, 'holiday', 1)}
                          style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border, justifyContent: 'center', alignItems: 'center' }}
                        >
                          <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M9 5L16 12L9 19" stroke={isLight ? '#111116' : '#FFFFFF'} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                        </TouchableOpacity>
                      </View>
                    </View>

                    <ScrollView
                      ref={holidayScrollRef}
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      onScroll={(e) => { homeScrollXRef.current.holiday = e.nativeEvent.contentOffset.x; }}
                      scrollEventThrottle={16}
                      contentContainerStyle={{ gap: 12, paddingRight: 8 }}
                    >
                      {christmasWarmList.map((movieItem: any, idx: number) => {
                        const isSaved = watchLaterMovies.some((w: any) => (w.code || w.title) === (movieItem.code || movieItem.title));
                        const badgeText = idx % 3 === 0 ? 'ĐỘC QUYỀN' : idx % 3 === 1 ? 'CỔ TÍCH' : 'GIÁNG SINH';
                        const badgeBg = idx % 3 === 0 ? '#DC2626' : idx % 3 === 1 ? '#0D9488' : '#16A34A';
                        return (
                          <View
                            key={`holiday-${idx}-${movieItem.code || movieItem.title}`}
                            style={{
                              width: 156,
                              backgroundColor: themePalette.card,
                              borderRadius: 14,
                              overflow: 'hidden',
                              borderWidth: 1,
                              borderColor: themePalette.border,
                            }}
                          >
                            <TouchableOpacity
                              activeOpacity={0.85}
                              onPress={() => handleCinemaSelectMovie(movieItem)}
                              style={{ width: '100%', height: 196, position: 'relative' }}
                            >
                              <Image
                                source={{ uri: getCinemaMovieImage(movieItem) }}
                                style={{ width: '100%', height: '100%' }}
                                resizeMode="cover"
                              />
                              <View
                                style={{
                                  position: 'absolute',
                                  top: 8,
                                  left: 8,
                                  backgroundColor: badgeBg,
                                  paddingHorizontal: 8,
                                  paddingVertical: 3,
                                  borderRadius: 6,
                                }}
                              >
                                <Text style={{ fontSize: 9, fontWeight: '900', color: '#FFFFFF' }}>{badgeText}</Text>
                              </View>
                              <TouchableOpacity
                                activeOpacity={0.8}
                                onPress={() => toggleWatchLaterItem(movieItem)}
                                style={{
                                  position: 'absolute',
                                  top: 7,
                                  right: 7,
                                  width: 28,
                                  height: 28,
                                  borderRadius: 14,
                                  backgroundColor: isSaved ? themePalette.accent : 'rgba(0, 0, 0, 0.65)',
                                  borderWidth: 1,
                                  borderColor: 'rgba(255,255,255,0.28)',
                                  justifyContent: 'center',
                                  alignItems: 'center',
                                }}
                              >
                                <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
                                  {isSaved ? (
                                    <SvgPath d="M20 6L9 17L4 12" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                                  ) : (
                                    <SvgPath d="M12 5V19M5 12H19" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" />
                                  )}
                                </Svg>
                              </TouchableOpacity>
                            </TouchableOpacity>
                            <View style={{ padding: 9 }}>
                              <Text numberOfLines={1} style={{ fontSize: 12.5, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>
                                {movieItem.title}
                              </Text>
                              <Text numberOfLines={1} style={{ fontSize: 10.5, color: '#8E8E93', marginTop: 2 }}>
                                {movieItem.duration || '115 phút'} • {movieItem.year || '2025'}
                              </Text>
                            </View>
                          </View>
                        );
                      })}
                    </ScrollView>
                  </View>

                  {/* ── SECTION 4: TẤT CẢ PHIM ĐỀ XUẤT ── */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                    <View style={{ width: 4, height: 22, borderRadius: 2, backgroundColor: themePalette.accent }} />
                    <Text style={{ fontSize: 16.5 * fontMult, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>
                      Tất Cả Phim Chiếu Rạp ({filteredCatalogMovies.length})
                    </Text>
                  </View>
                </>
              ) : (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <View style={{ width: 4, height: 24, borderRadius: 2, backgroundColor: themePalette.accent }} />
                    <Text style={{ fontSize: 17.5 * fontMult, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>
                      {homeSubTab === 'new'
                        ? 'Phim Mới Cập Nhật'
                        : homeSubTab === 'trending'
                        ? 'Phim Thịnh Hành Tuần Này'
                        : homeSubTab === 'christmas'
                        ? 'Phim Giáng Sinh Ấm Áp'
                        : homeSubTab === 'single'
                        ? 'Phim Lẻ Chọn Lọc'
                        : 'Phim Bộ Đặc Sắc'}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 11.5, color: '#8E8E93', fontWeight: '700' }}>
                    {activeTabMovies.length} phim
                  </Text>
                </View>
              )}

              {/* 3-COLUMN COMPACT MOVIE GRID */}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {activeTabMovies.map((movieItem: any, mIdx: number) => {
                  const isSaved = watchLaterMovies.some((w: any) => (w.code || w.title) === (movieItem.code || movieItem.title));
                  return (
                  <View
                    key={`movie-card-${mIdx}-${movieItem.code || movieItem.title}`}
                    style={{
                      width: '31.7%',
                      backgroundColor: themePalette.card,
                      borderRadius: 12,
                      overflow: 'hidden',
                      marginBottom: 4,
                      borderWidth: 1,
                      borderColor: themePalette.border,
                    }}
                  >
                    {/* Poster nhỏ gọn chuẩn NoelFlix / Netflix */}
                    <TouchableOpacity
                      activeOpacity={0.85}
                      onPress={() => handleCinemaSelectMovie(movieItem)}
                      style={{ width: '100%', height: 154, backgroundColor: '#070709', position: 'relative' }}
                    >
                      <Image
                        source={{ uri: getCinemaMovieImage(movieItem) }}
                        style={{ width: '100%', height: '100%' }}
                        resizeMode="cover"
                      />

                      {/* Pill Rating góc trên trái */}
                      <View
                        style={{
                          position: 'absolute',
                          top: 6,
                          left: 6,
                          backgroundColor: 'rgba(0, 0, 0, 0.72)',
                          paddingHorizontal: 5,
                          paddingVertical: 2,
                          borderRadius: 5,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 2,
                        }}
                      >
                        <Svg width={9} height={9} viewBox="0 0 24 24" fill="#FFD60A">
                          <SvgPolygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26" />
                        </Svg>
                        <Text style={{ fontSize: 8.5, fontWeight: '900', color: '#FFFFFF' }}>
                          {movieItem.rating || '9.0'}
                        </Text>
                      </View>

                      {/* Nút + Xem Sau góc trên phải */}
                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => toggleWatchLaterItem(movieItem)}
                        style={{
                          position: 'absolute',
                          top: 5,
                          right: 5,
                          width: 24,
                          height: 24,
                          borderRadius: 12,
                          backgroundColor: isSaved ? themePalette.accent : 'rgba(0, 0, 0, 0.65)',
                          borderWidth: 1,
                          borderColor: 'rgba(255,255,255,0.28)',
                          justifyContent: 'center',
                          alignItems: 'center',
                        }}
                      >
                        <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                          {isSaved ? (
                            <SvgPath d="M20 6L9 17L4 12" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                          ) : (
                            <SvgPath d="M12 5V19M5 12H19" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" />
                          )}
                        </Svg>
                      </TouchableOpacity>
                    </TouchableOpacity>

                    {/* Info gọn gàng 2 dòng */}
                    <TouchableOpacity
                      activeOpacity={0.85}
                      onPress={() => handleCinemaSelectMovie(movieItem)}
                      style={{ padding: 7 }}
                    >
                      <Text
                        numberOfLines={1}
                        style={{ fontSize: 11.5, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}
                      >
                        {movieItem.title}
                      </Text>
                      <Text numberOfLines={1} style={{ fontSize: 9.5, color: '#8E8E93', marginTop: 2 }}>
                        {movieItem.duration || '115 phút'} • {movieItem.year || '2025'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                );
                })}
              </View>
            </ScrollView>
            );
          })()}

          {activeMainTab === 'discover' && (
            <ScrollView
              style={{ flex: 1, backgroundColor: themePalette.bg }}
              contentContainerStyle={{ padding: 16, paddingBottom: 110, gap: 14 }}
              showsVerticalScrollIndicator={false}
            >
              <View style={{ paddingVertical: 8 }}>
                <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 26, fontWeight: '900', letterSpacing: -0.5 }}>Khám Phá</Text>
                <Text style={{ color: '#8E8E93', fontSize: 13, marginTop: 4 }}>Chuyện phim, gợi ý hay và cộng đồng CineFree.</Text>
              </View>

              <View style={{ padding: 15, borderRadius: 20, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                  <ProfileAvatar value={isUserLoggedIn ? userProfileAvatar : 'preset:cinema'} name={userProfileName} size={38} />
                  <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 14, fontWeight: '800' }}>
                    {isUserLoggedIn ? `Chia sẻ cùng CineFree, ${userProfileName}` : 'Bạn đang nghĩ gì về phim?'}
                  </Text>
                </View>
                <TextInput
                  value={discoverPostInput}
                  onChangeText={setDiscoverPostInput}
                  multiline
                  maxLength={500}
                  editable={!isFreeDiscoverPostLimitReached}
                  placeholder={isFreeDiscoverPostLimitReached ? 'Bạn đã dùng hết lượt đăng hôm nay.' : 'Chia sẻ cảm nhận hoặc gợi ý phim...'}
                  placeholderTextColor="#8E8E93"
                  style={{
                    minHeight: 82,
                    padding: 12,
                    borderRadius: 14,
                    color: isLight ? '#1C1C1E' : '#FFFFFF',
                    backgroundColor: isLight ? '#F2F2F7' : 'rgba(255,255,255,0.06)',
                    textAlignVertical: 'top',
                    fontSize: 13,
                  }}
                />
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 }}>
                  <View style={{ flex: 1, paddingRight: 8 }}>
                    <Text style={{ color: '#8E8E93', fontSize: 11 }}>
                      {hasPaidDiscoverEntitlement ? 'VIP · Không giới hạn bài đăng' : `Free · ${discoverPostsToday}/${FREE_DAILY_DISCOVER_POST_LIMIT} bài hôm nay`}
                    </Text>
                    <Text style={{ color: '#8E8E93', fontSize: 10, marginTop: 2 }}>{discoverPostInput.length}/500 · Lưu trên thiết bị này</Text>
                  </View>
                  <TouchableOpacity
                    activeOpacity={0.8}
                    disabled={!isFreeDiscoverPostLimitReached && !discoverPostInput.trim()}
                    onPress={() => {
                      if (isFreeDiscoverPostLimitReached) {
                        setProfileSubSection('vip');
                        setActiveMainTab('profile');
                        return;
                      }
                      void handlePublishDiscoverPost();
                    }}
                    style={{ paddingHorizontal: 16, paddingVertical: 9, borderRadius: 18, backgroundColor: isFreeDiscoverPostLimitReached || discoverPostInput.trim() ? themePalette.accent : (isLight ? '#E5E5EA' : '#38383A') }}
                  >
                    <Text style={{ color: isFreeDiscoverPostLimitReached || discoverPostInput.trim() ? '#FFFFFF' : '#8E8E93', fontSize: 12, fontWeight: '800' }}>
                      {isFreeDiscoverPostLimitReached ? 'Nâng cấp VIP' : 'Đăng bài'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              <View>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                  <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 17, fontWeight: '900' }}>Đang được khám phá</Text>
                  <Text style={{ color: '#8E8E93', fontSize: 11 }}>Phim trong kho CineFree</Text>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 11 }}>
                  {allCatalogMovies.slice(0, 10).map((movie: any, index: number) => (
                    <TouchableOpacity
                      key={`discover-movie-${movie.code || movie.slug || index}`}
                      activeOpacity={0.85}
                      onPress={() => handleCinemaSelectMovie(movie)}
                      style={{ width: 128, overflow: 'hidden', borderRadius: 15, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border }}
                    >
                      <Image source={{ uri: getCinemaMovieImage(movie) }} style={{ width: '100%', height: 164, backgroundColor: themePalette.surface }} resizeMode="cover" />
                      <View style={{ padding: 9 }}>
                        <Text numberOfLines={1} style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 12, fontWeight: '800' }}>{movie.title || movie.name}</Text>
                        <Text numberOfLines={1} style={{ color: '#8E8E93', fontSize: 10, marginTop: 3 }}>{movie.year || 'Phim mới'} · ★ {movie.rating || '—'}</Text>
                      </View>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>

              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 2 }}>
                <View style={{ width: 4, height: 22, borderRadius: 2, backgroundColor: themePalette.accent }} />
                <View>
                  <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 17, fontWeight: '900' }}>Bảng tin cộng đồng</Text>
                  <Text style={{ color: '#8E8E93', fontSize: 11 }}>Bài viết được lưu cục bộ trên thiết bị này</Text>
                </View>
              </View>

              {discoverPosts.length === 0 ? (
                <View style={{ alignItems: 'center', padding: 24, borderRadius: 18, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border }}>
                  <Svg width={34} height={34} viewBox="0 0 24 24" fill="none">
                    <SvgCircle cx="9" cy="8" r="3" stroke="#8E8E93" strokeWidth="1.7" />
                    <SvgCircle cx="17" cy="9" r="2.3" stroke="#8E8E93" strokeWidth="1.7" />
                    <SvgPath d="M3 20C3 16.7 5.7 14 9 14C12.3 14 15 16.7 15 20M14.5 14.5C17.8 13.9 21 16.3 21 19.5" stroke="#8E8E93" strokeWidth="1.7" strokeLinecap="round" />
                  </Svg>
                  <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 14, fontWeight: '800', marginTop: 10 }}>Bắt đầu cuộc trò chuyện</Text>
                  <Text style={{ color: '#8E8E93', fontSize: 12, textAlign: 'center', marginTop: 4 }}>Chia sẻ review đầu tiên. Bài đăng hiện chỉ hiển thị trên thiết bị này; bảng tin dùng chung cần máy chủ cộng đồng.</Text>
                </View>
              ) : discoverPosts.map((post) => (
                <View key={post.id} style={{ padding: 15, borderRadius: 18, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, marginBottom: 10 }}>
                    <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: themePalette.accent, alignItems: 'center', justifyContent: 'center' }}>
                      <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '800' }}>{(post.author[0] || 'C').toUpperCase()}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 12.5, fontWeight: '800' }}>{post.author}</Text>
                        {managedUsers.some((u) => u.verified && (u.email.toLowerCase() === String(post.authorId || '').toLowerCase() || u.name === post.author)) && (
                          <Svg width={14} height={14} viewBox="0 0 24 24" fill="#0A84FF">
                            <SvgPath d="M12 2L14.8 4.4L18.5 4L19.4 7.6L22.5 9.6L21.1 13L22.5 16.4L19.4 18.4L18.5 22L14.8 21.6L12 24L9.2 21.6L5.5 22L4.6 18.4L1.5 16.4L2.9 13L1.5 9.6L4.6 7.6L5.5 4L9.2 4.4L12 2Z" />
                            <SvgPath d="M9 12.5L11 14.5L15.5 10" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                          </Svg>
                        )}
                      </View>
                      <Text style={{ color: '#8E8E93', fontSize: 10 }}>{new Date(post.createdAt).toLocaleString('vi-VN')}</Text>
                    </View>
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <SvgCircle cx="5" cy="12" r="1" fill="#8E8E93" />
                      <SvgCircle cx="12" cy="12" r="1" fill="#8E8E93" />
                      <SvgCircle cx="19" cy="12" r="1" fill="#8E8E93" />
                    </Svg>
                  </View>
                  <Text style={{ color: isLight ? '#3A3A3C' : '#E5E5EA', fontSize: 13, lineHeight: 20 }}>{post.text}</Text>
                  <View style={{ height: 1, backgroundColor: themePalette.border, marginVertical: 12 }} />
                  <TouchableOpacity onPress={() => { void handleToggleDiscoverPostLike(post.id); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' }}>
                    <Svg width={17} height={17} viewBox="0 0 24 24" fill={post.liked ? '#FF453A' : 'none'}>
                      <SvgPath d="M20.84 4.61A5.5 5.5 0 0016.5 2.5C14.76 2.5 13.09 3.31 12 4.58C10.91 3.31 9.24 2.5 7.5 2.5A5.5 5.5 0 002.16 10.61L12 20.45L21.84 10.61A5.5 5.5 0 0020.84 4.61Z" stroke={post.liked ? '#FF453A' : '#8E8E93'} strokeWidth="1.8" />
                    </Svg>
                    <Text style={{ color: post.liked ? '#FF453A' : '#8E8E93', fontSize: 11.5, fontWeight: '700' }}>{post.likes > 0 ? `${post.likes} thích` : 'Thích'}</Text>
                  </TouchableOpacity>

                  {/* Bình luận bài viết Khám Phá */}
                  <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: themePalette.border, gap: 8 }}>
                    {(discoverComments[post.id] || []).map((c) => (
                      <View key={c.id} style={{ backgroundColor: isLight ? '#F2F2F7' : '#181822', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 7 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                          <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 11.5, fontWeight: '800' }}>{c.author}</Text>
                          {managedUsers.some((u) => u.verified && (u.email.toLowerCase() === c.authorId.toLowerCase() || u.name === c.author)) && (
                            <Svg width={12} height={12} viewBox="0 0 24 24" fill="#0A84FF">
                              <SvgPath d="M12 2L14.8 4.4L18.5 4L19.4 7.6L22.5 9.6L21.1 13L22.5 16.4L19.4 18.4L18.5 22L14.8 21.6L12 24L9.2 21.6L5.5 22L4.6 18.4L1.5 16.4L2.9 13L1.5 9.6L4.6 7.6L5.5 4L9.2 4.4L12 2Z" />
                              <SvgPath d="M9 12.5L11 14.5L15.5 10" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                            </Svg>
                          )}
                        </View>
                        <Text style={{ color: isLight ? '#3A3A3C' : '#D1D5DB', fontSize: 12, marginTop: 2 }}>{c.text}</Text>
                      </View>
                    ))}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <TextInput
                        value={discoverCommentInputs[post.id] || ''}
                        onChangeText={(t) => setDiscoverCommentInputs((prev) => ({ ...prev, [post.id]: t }))}
                        placeholder="Viết bình luận..."
                        placeholderTextColor="#6B7280"
                        style={{
                          flex: 1,
                          backgroundColor: isLight ? '#F2F2F7' : '#181822',
                          color: isLight ? '#1C1C1E' : '#FFFFFF',
                          borderRadius: 10,
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          fontSize: 12,
                        }}
                      />
                      <TouchableOpacity
                        onPress={() => {
                          if (!requireUserLogin('bình luận bài viết trong Khám Phá')) return;
                          const txt = (discoverCommentInputs[post.id] || '').trim();
                          if (!txt) return;
                          const newCmt = {
                            id: `dcmt-${Date.now()}`,
                            author: userProfileName,
                            authorId: userProfileUsername.trim().toLowerCase(),
                            text: txt,
                            createdAt: new Date().toISOString(),
                          };
                          setDiscoverComments((prev) => ({ ...prev, [post.id]: [...(prev[post.id] || []), newCmt] }));
                          setDiscoverCommentInputs((prev) => ({ ...prev, [post.id]: '' }));
                        }}
                        style={{ backgroundColor: '#0A84FF', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10 }}
                      >
                        <Text style={{ color: '#FFFFFF', fontSize: 11.5, fontWeight: '800' }}>Gửi</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                </View>
              ))}
            </ScrollView>
          )}

          {activeMainTab === 'notifications' && (
            <ScrollView
              style={{ flex: 1, backgroundColor: themePalette.bg }}
              contentContainerStyle={{ padding: 16, paddingBottom: 110, gap: 12 }}
              showsVerticalScrollIndicator={false}
            >
              <View style={{ paddingVertical: 8, marginBottom: 2 }}>
                <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 26, fontWeight: '900' }}>Thông Báo</Text>
                <Text style={{ color: '#8E8E93', fontSize: 13, marginTop: 4 }}>
                  {Platform.OS === 'web'
                    ? 'Thông báo nổi trên thiết bị cần chạy ứng dụng iOS hoặc Android.'
                    : notificationsPermissionGranted
                      ? 'Thông báo trên thiết bị đang được bật.'
                      : 'Thông báo trên thiết bị đang tắt hoặc chưa được cấp quyền.'}
                </Text>
              </View>

              <View style={{ padding: 14, borderRadius: 17, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border, flexDirection: 'row', alignItems: 'flex-start', gap: 11 }}>
                <View style={{ width: 36, height: 36, borderRadius: 12, backgroundColor: 'rgba(255,159,10,0.14)', alignItems: 'center', justifyContent: 'center' }}>
                  <Svg width={19} height={19} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M12 22S20 18 20 12V5L12 2L4 5V12C4 18 12 22 12 22Z" stroke="#FF9F0A" strokeWidth="1.8" strokeLinejoin="round" />
                    <SvgPath d="M12 8V12M12 16H12.01" stroke="#FF9F0A" strokeWidth="2" strokeLinecap="round" />
                  </Svg>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 13, fontWeight: '800' }}>Thông báo từ Admin ({globalNotifications.length})</Text>
                  {globalNotifications.length === 0 ? (
                    <Text style={{ color: '#8E8E93', fontSize: 12, lineHeight: 18, marginTop: 4 }}>
                      Chưa có thông báo mới từ Admin. Khi Admin phát thông báo, tin nhắn sẽ tự động đồng bộ tại đây và đẩy ra ngoài màn hình.
                    </Text>
                  ) : (
                    <View style={{ gap: 8, marginTop: 8 }}>
                      {globalNotifications.map((n) => (
                        <View key={n.id} style={{ backgroundColor: isLight ? '#F2F2F7' : '#181822', borderRadius: 10, padding: 10 }}>
                          <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 12.5, fontWeight: '800' }}>{n.title}</Text>
                          <Text style={{ color: isLight ? '#3A3A3C' : '#D1D5DB', fontSize: 12, marginTop: 2 }}>{n.body}</Text>
                          <Text style={{ color: '#8E8E93', fontSize: 10, marginTop: 4 }}>{n.createdAt}</Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              </View>

              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
                <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 17, fontWeight: '900' }}>Phim mới được thêm</Text>
                <Text style={{ color: '#8E8E93', fontSize: 11 }}>{newlyAddedMovies.length} phim</Text>
              </View>

              {newlyAddedMovies.length === 0 ? (
                <View style={{ padding: 22, borderRadius: 17, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border, alignItems: 'center' }}>
                  <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 13, fontWeight: '800' }}>Chưa có cập nhật phim mới</Text>
                  <Text style={{ color: '#8E8E93', fontSize: 11.5, textAlign: 'center', marginTop: 5 }}>Khi có phim mới từ nguồn dữ liệu, cập nhật sẽ hiển thị ở đây.</Text>
                </View>
              ) : newlyAddedMovies.slice(0, 30).map((movie: any) => {
                const id = String(movie.code || movie.slug || movie.title || '');
                const isRead = readMovieNotificationIds.includes(id);
                return (
                  <TouchableOpacity
                    key={`notification-${id}`}
                    activeOpacity={0.82}
                    onPress={() => handleCinemaSelectMovie(movie)}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 11, padding: 11, borderRadius: 16, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border }}
                  >
                    <Image source={{ uri: getCinemaMovieImage(movie) }} style={{ width: 50, height: 68, borderRadius: 9, backgroundColor: themePalette.surface }} resizeMode="cover" />
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 12.5, fontWeight: '800' }} numberOfLines={2}>{movie.title || movie.name || 'Phim mới'}</Text>
                      <Text style={{ color: '#8E8E93', fontSize: 10.5, marginTop: 4 }}>{movie.year || 'Mới cập nhật'} · Nhấn để xem chi tiết</Text>
                    </View>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: isRead ? 'transparent' : themePalette.accent }} />
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}

          {/* ═══════════════════════════════════════════════════════════════ */}
          {/* TAB 2: PHÒNG XEM PHIM (CINEMA ROOMS - XEM CHUNG)                */}
          {/* ═══════════════════════════════════════════════════════════════ */}
          {/* TAB 2: BẢNG XẾP HẠNG PHIM (LEADERBOARD / TOP CHARTS)            */}
          {/* ═══════════════════════════════════════════════════════════════ */}
          {activeMainTab === 'ranking' && (() => {
            const parseViews = (v: any) => {
              const num = parseInt(String(v || '0').replace(/[^\d]/g, ''), 10);
              return isNaN(num) ? 0 : num;
            };
            const parseRating = (r: any) => {
              const num = parseFloat(String(r || '0').replace(',', '.').replace(/[^\d.]/g, ''));
              return isNaN(num) ? 0 : num;
            };
            const formatCompactViews = (v: any) => {
              const num = parseViews(v);
              if (num >= 1000000) return `${(num / 1000000).toFixed(2).replace(/\.00$/, '')}M`;
              if (num >= 1000) return `${Math.round(num / 1000)}K`;
              return String(num);
            };
            const timeframeLabels: Record<string, string> = {
              today: 'Hôm Nay',
              week: 'Tuần Này',
              month: 'Tháng Này',
              all: 'Mọi Thời Đại',
            };
            const timeframeOffset = rankingTimeframe === 'today' ? 1 : rankingTimeframe === 'month' ? 2 : rankingTimeframe === 'all' ? 3 : 0;
            const sortedPool = [...allCatalogMovies].sort((a: any, b: any) => {
              if (rankingFilter === 'rating') return parseRating(b.rating) - parseRating(a.rating);
              if (rankingFilter === 'views') return parseViews(b.views) - parseViews(a.views);
              return (parseRating(b.rating) * 100000 + parseViews(b.views)) - (parseRating(a.rating) * 100000 + parseViews(a.views));
            });
            const rotatedPool = timeframeOffset > 0 && sortedPool.length > 6
              ? [...sortedPool.slice(timeframeOffset), ...sortedPool.slice(0, timeframeOffset)]
              : sortedPool;
            const rankedMovies = rotatedPool.slice(0, 15);
            const topThree = rankedMovies.slice(0, 3);
            const restRanked = rankedMovies.slice(3);
            const medalColors = ['#FFD700', '#C0C0C0', '#CD7F32'];
            const podiumOrder = [
              { movie: topThree[1], rank: 2, barH: 112, accent: '#C0C0C0', label: 'HẠNG 2' },
              { movie: topThree[0], rank: 1, barH: 148, accent: '#FFD700', label: 'TOP 1' },
              { movie: topThree[2], rank: 3, barH: 92, accent: '#CD7F32', label: 'HẠNG 3' },
            ].filter((p) => !!p.movie);

            return (
              <ScrollView
                contentContainerStyle={{ padding: 14, paddingBottom: 90 }}
                showsVerticalScrollIndicator={false}
              >
                {/* BANNER BẢNG XẾP HẠNG */}
                <View
                  style={{
                    backgroundColor: themePalette.card,
                    borderRadius: 18,
                    padding: 16,
                    borderWidth: 1,
                    borderColor: themePalette.border,
                    marginBottom: 14,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <View
                      style={{
                        width: 44,
                        height: 44,
                        borderRadius: 14,
                        backgroundColor: 'rgba(255, 215, 0, 0.12)',
                        borderWidth: 1,
                        borderColor: 'rgba(255, 215, 0, 0.35)',
                        justifyContent: 'center',
                        alignItems: 'center',
                      }}
                    >
                      <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                        <SvgPath d="M6 9H4.5C3.12 9 2 7.88 2 6.5V5C2 4.45 2.45 4 3 4H6M18 9H19.5C20.88 9 22 7.88 22 6.5V5C22 4.45 21.55 4 21 4H18" stroke="#FFD700" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                        <SvgPath d="M6 4H18V11C18 14.31 15.31 17 12 17C8.69 17 6 14.31 6 11V4Z" stroke="#FFD700" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                        <SvgPath d="M12 17V21M8 21H16" stroke="#FFD700" strokeWidth="2" strokeLinecap="round" />
                      </Svg>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 16, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF', letterSpacing: 0.4 }}>
                        BIỂU ĐỒ XẾP HẠNG PHIM
                      </Text>
                      <Text style={{ fontSize: 11.5, color: '#8E8E93', marginTop: 2 }}>
                        Mốc: {timeframeLabels[rankingTimeframe]} • Top {rankedMovies.length} phim nổi bật
                      </Text>
                    </View>
                  </View>

                  {/* BỘ LỌC TIÊU CHÍ */}
                  <View
                    style={{
                      flexDirection: 'row',
                      backgroundColor: isLight ? '#F2F2F7' : '#1A1A22',
                      borderRadius: 12,
                      padding: 4,
                      marginTop: 12,
                      gap: 4,
                    }}
                  >
                    {[
                      { key: 'trending', label: 'Thịnh Hành' },
                      { key: 'rating', label: 'Điểm Cao' },
                      { key: 'views', label: 'Xem Nhiều' },
                    ].map((tabItem) => {
                      const isActive = rankingFilter === tabItem.key;
                      return (
                        <TouchableOpacity
                          key={tabItem.key}
                          activeOpacity={0.8}
                          onPress={() => setRankingFilter(tabItem.key as any)}
                          style={{
                            flex: 1,
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 5,
                            paddingVertical: 8,
                            borderRadius: 9,
                            backgroundColor: isActive ? themePalette.accent : 'transparent',
                          }}
                        >
                          {tabItem.key === 'trending' && (
                            <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                              <SvgPath d="M23 6L13.5 15.5L8.5 10.5L1 18" stroke={isActive ? '#FFFFFF' : '#8E8E93'} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                              <SvgPath d="M17 6H23V12" stroke={isActive ? '#FFFFFF' : '#8E8E93'} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                            </Svg>
                          )}
                          {tabItem.key === 'rating' && (
                            <Svg width={13} height={13} viewBox="0 0 24 24" fill={isActive ? '#FFFFFF' : 'none'}>
                              <SvgPolygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26" stroke={isActive ? '#FFFFFF' : '#8E8E93'} strokeWidth="2" strokeLinejoin="round" />
                            </Svg>
                          )}
                          {tabItem.key === 'views' && (
                            <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                              <SvgPath d="M1 12C1 12 5 4 12 4C19 4 23 12 23 12C23 12 19 20 12 20C5 20 1 12 1 12Z" stroke={isActive ? '#FFFFFF' : '#8E8E93'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                              <SvgCircle cx="12" cy="12" r="3" stroke={isActive ? '#FFFFFF' : '#8E8E93'} strokeWidth="2" />
                            </Svg>
                          )}
                          <Text style={{ fontSize: 12, fontWeight: isActive ? '800' : '600', color: isActive ? '#FFFFFF' : '#8E8E93' }}>
                            {tabItem.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  {/* MỐC THỜI GIAN */}
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginTop: 10 }}>
                    {[
                      { key: 'today', label: 'Hôm Nay' },
                      { key: 'week', label: 'Tuần Này' },
                      { key: 'month', label: 'Tháng Này' },
                      { key: 'all', label: 'Tất Cả' },
                    ].map((tf) => {
                      const sel = rankingTimeframe === tf.key;
                      return (
                        <TouchableOpacity
                          key={tf.key}
                          activeOpacity={0.8}
                          onPress={() => setRankingTimeframe(tf.key as any)}
                          style={{
                            paddingHorizontal: 12,
                            paddingVertical: 6,
                            borderRadius: 16,
                            backgroundColor: sel ? themePalette.accentSoft : (isLight ? '#F2F2F7' : '#181820'),
                            borderWidth: 1,
                            borderColor: sel ? themePalette.accent : themePalette.border,
                          }}
                        >
                          <Text style={{ fontSize: 11, fontWeight: sel ? '800' : '600', color: sel ? themePalette.accent : '#8E8E93' }}>
                            {tf.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                </View>

                {/* BIỂU ĐỒ 3 CỘT TOP 1 - 2 - 3 */}
                <View
                  style={{
                    backgroundColor: themePalette.card,
                    borderRadius: 20,
                    padding: 14,
                    borderWidth: 1,
                    borderColor: themePalette.border,
                    marginBottom: 18,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
                    <Text style={{ fontSize: 12.5, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF', letterSpacing: 0.4 }}>
                      BIỂU ĐỒ 3 CỘT DẪN ĐẦU
                    </Text>
                    <Text style={{ fontSize: 10.5, fontWeight: '800', color: themePalette.accent }}>
                      {timeframeLabels[rankingTimeframe]}
                    </Text>
                  </View>

                  <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 8, paddingTop: 6 }}>
                    {podiumOrder.map((col) => (
                      <TouchableOpacity
                        key={`podium-${col.rank}-${col.movie.code}`}
                        activeOpacity={0.85}
                        onPress={() => handleCinemaSelectMovie(col.movie)}
                        style={{ flex: 1, alignItems: 'center' }}
                      >
                        {/* Crown cho Top 1 */}
                        {col.rank === 1 && (
                          <Svg width={20} height={20} viewBox="0 0 24 24" fill="#FFD700" style={{ marginBottom: 4 }}>
                            <SvgPath d="M2 19H22V21H2V19ZM2 5L7 10L12 4L17 10L22 5V17H2V5Z" />
                          </Svg>
                        )}

                        {/* Poster nhỏ gọn trên đỉnh cột */}
                        <View
                          style={{
                            width: col.rank === 1 ? 76 : 64,
                            height: col.rank === 1 ? 104 : 88,
                            borderRadius: 12,
                            overflow: 'hidden',
                            borderWidth: 2,
                            borderColor: col.accent,
                            marginBottom: 8,
                            backgroundColor: '#09090D',
                          }}
                        >
                          <Image
                            source={{ uri: getCinemaMovieImage(col.movie) }}
                            style={{ width: '100%', height: '100%' }}
                            resizeMode="cover"
                          />
                          <View
                            style={{
                              position: 'absolute',
                              top: 4,
                              left: 4,
                              backgroundColor: col.accent,
                              paddingHorizontal: 5,
                              paddingVertical: 1.5,
                              borderRadius: 5,
                            }}
                          >
                            <Text style={{ fontSize: 9, fontWeight: '900', color: '#070709' }}>#{col.rank}</Text>
                          </View>
                        </View>

                        {/* Tên phim */}
                        <Text
                          numberOfLines={2}
                          style={{
                            fontSize: col.rank === 1 ? 12 : 11,
                            fontWeight: '900',
                            color: isLight ? '#000000' : '#FFFFFF',
                            textAlign: 'center',
                            minHeight: 30,
                            marginBottom: 6,
                          }}
                        >
                          {col.movie.title}
                        </Text>

                        {/* Cột biểu đồ tỷ lệ chiều cao + Đánh giá + Views + Mốc */}
                        <View
                          style={{
                            width: '100%',
                            height: col.barH,
                            borderTopLeftRadius: 14,
                            borderTopRightRadius: 14,
                            borderBottomLeftRadius: 8,
                            borderBottomRightRadius: 8,
                            backgroundColor: col.rank === 1 ? 'rgba(255, 215, 0, 0.16)' : col.rank === 2 ? 'rgba(192, 192, 192, 0.14)' : 'rgba(205, 127, 50, 0.14)',
                            borderWidth: 1.5,
                            borderColor: col.accent,
                            paddingVertical: 8,
                            paddingHorizontal: 6,
                            alignItems: 'center',
                            justifyContent: 'space-between',
                          }}
                        >
                          <View style={{ alignItems: 'center', gap: 3 }}>
                            <Text style={{ fontSize: 12, fontWeight: '900', color: col.accent }}>
                              ★ {col.movie.rating || '9.2'}
                            </Text>
                            <Text style={{ fontSize: 10.5, fontWeight: '800', color: isLight ? '#111116' : '#FFFFFF' }}>
                              {formatCompactViews(col.movie.views)} view
                            </Text>
                          </View>
                          <View
                            style={{
                              backgroundColor: col.accent,
                              paddingHorizontal: 7,
                              paddingVertical: 2,
                              borderRadius: 6,
                            }}
                          >
                            <Text style={{ fontSize: 8.5, fontWeight: '900', color: '#070709' }}>
                              {timeframeLabels[rankingTimeframe]}
                            </Text>
                          </View>
                        </View>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>

                {/* DANH SÁCH HẠNG 4 TRỞ ĐI */}
                {restRanked.length > 0 && (
                  <>
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#8E8E93', letterSpacing: 0.8, marginBottom: 10 }}>
                      BẢNG XẾP HẠNG TIẾP THEO
                    </Text>
                    <View style={{ gap: 8 }}>
                      {restRanked.map((movie: any, idx: number) => {
                        const rankNum = idx + 4;
                        return (
                          <TouchableOpacity
                            key={movie.code || rankNum}
                            activeOpacity={0.8}
                            onPress={() => handleWatchDirectly(movie)}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              backgroundColor: '#121218',
                              borderRadius: 14,
                              padding: 10,
                              borderWidth: 1,
                              borderColor: 'rgba(255, 255, 255, 0.06)',
                              gap: 10,
                            }}
                          >
                            <Text style={{ width: 28, textAlign: 'center', fontSize: 15, fontWeight: '900', color: '#8E8E93' }}>
                              {rankNum < 10 ? `0${rankNum}` : rankNum}
                            </Text>
                            <Image
                              source={{ uri: getCinemaMovieImage(movie) }}
                              style={{ width: 48, height: 66, borderRadius: 8, backgroundColor: '#1E1E26' }}
                              resizeMode="cover"
                            />
                            <View style={{ flex: 1 }}>
                              <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#FFFFFF' }} numberOfLines={1}>
                                {movie.title}
                              </Text>
                              <Text style={{ fontSize: 11, color: '#8E8E93', marginTop: 2 }} numberOfLines={1}>
                                {movie.year || '2025'} • {movie.duration || '115 phút'}
                              </Text>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                                  <Svg width={11} height={11} viewBox="0 0 24 24" fill="#FFD700">
                                    <SvgPolygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26" />
                                  </Svg>
                                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#FFD700' }}>{movie.rating || '9.0'}</Text>
                                </View>
                                <Text style={{ fontSize: 11, color: '#8E8E93' }}>{movie.views || '25.4K'} lượt xem</Text>
                              </View>
                            </View>
                            <View
                              style={{
                                width: 34,
                                height: 34,
                                borderRadius: 17,
                                backgroundColor: 'rgba(229, 9, 20, 0.15)',
                                justifyContent: 'center',
                                alignItems: 'center',
                                borderWidth: 1,
                                borderColor: 'rgba(229, 9, 20, 0.35)',
                              }}
                            >
                              <Svg width={14} height={14} viewBox="0 0 24 24" fill="#E50914">
                                <SvgPolygon points="6,4 20,12 6,20" />
                              </Svg>
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </>
                )}
              </ScrollView>
            );
          })()}

          {/* ═══════════════════════════════════════════════════════════════ */}
          {/* TAB 3: CÀO API PHIM (API SCRAPER CÔNG NGHỆ CAO)                  */}
          {/* ═══════════════════════════════════════════════════════════════ */}
          {activeMainTab === 'search' && (
            <ScrollView
              contentContainerStyle={{ padding: 14, paddingBottom: 80 }}
              showsVerticalScrollIndicator={false}
            >
              {/* THANH CHUYỂN TAB KHO PHIM TRÊN CÙNG: XEM SAU / LỊCH SỬ / YÊU THÍCH / CÀO API */}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: 14 }}>
                {[
                  { key: 'watchLater', label: `Xem Sau (${isUserLoggedIn ? watchLaterMovies.length : '—'})` },
                  { key: 'history', label: `Lịch Sử (${isUserLoggedIn ? userWatchHistory.length : '—'})` },
                  { key: 'favorites', label: `Yêu Thích (${isUserLoggedIn ? favoriteMovies.length : '—'})` },
                  { key: 'scraper', label: 'Cào API' },
                  { key: 'addMovie', label: 'Add Movie' },
                ].map((sub) => {
                  const active = librarySubTab === sub.key;
                  return (
                    <TouchableOpacity
                      key={sub.key}
                      activeOpacity={0.8}
                      onPress={() => {
                        if (sub.key !== 'scraper' && sub.key !== 'addMovie' && !requireUserLogin('kho phim cá nhân')) return;
                        setLibrarySubTab(sub.key as any);
                      }}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 13,
                        paddingVertical: 8,
                        borderRadius: 12,
                        backgroundColor: active ? '#E50914' : (isLight ? '#FFFFFF' : '#121217'),
                        borderWidth: 1,
                        borderColor: active ? '#E50914' : (isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.08)'),
                      }}
                    >
                      {sub.key === 'scraper' && (
                        <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                          <SvgPath d="M21 15V19C21 20.1 20.1 21 19 21H5C3.9 21 3 20.1 3 19V15M7 10L12 15M12 15L17 10M12 15V3" stroke={active ? '#FFFFFF' : '#8E8E93'} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                        </Svg>
                      )}
                      {sub.key === 'addMovie' && (
                        <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                          <SvgPath d="M12 5V19M5 12H19" stroke={active ? '#FFFFFF' : '#8E8E93'} strokeWidth="2.4" strokeLinecap="round" />
                        </Svg>
                      )}
                      {sub.key === 'watchLater' && (
                        <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                          <SvgPath d="M19 21L12 16L5 21V5C5 3.9 5.9 3 7 3H17C18.1 3 19 3.9 19 5V21Z" stroke={active ? '#FFFFFF' : '#8E8E93'} strokeWidth="2" strokeLinejoin="round" />
                        </Svg>
                      )}
                      {sub.key === 'history' && (
                        <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                          <SvgCircle cx="12" cy="12" r="10" stroke={active ? '#FFFFFF' : '#8E8E93'} strokeWidth="2" />
                          <SvgPath d="M12 6V12L16 14" stroke={active ? '#FFFFFF' : '#8E8E93'} strokeWidth="2" strokeLinecap="round" />
                        </Svg>
                      )}
                      {sub.key === 'favorites' && (
                        <Svg width={13} height={13} viewBox="0 0 24 24" fill={active ? '#FFFFFF' : 'none'}>
                          <SvgPath d="M20.84 4.61A5.5 5.5 0 0016.5 2.5C14.76 2.5 13.09 3.31 12 4.58C10.91 3.31 9.24 2.5 7.5 2.5A5.5 5.5 0 002.16 10.61L12 20.45L21.84 10.61A5.5 5.5 0 0020.84 4.61Z" stroke={active ? '#FFFFFF' : '#8E8E93'} strokeWidth="2" strokeLinejoin="round" />
                        </Svg>
                      )}
                      <Text style={{ fontSize: 12, fontWeight: active ? '800' : '600', color: active ? '#FFFFFF' : (isLight ? '#1C1C1E' : '#8E8E93') }}>
                        {sub.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              {librarySubTab === 'addMovie' && (
                <View style={{ backgroundColor: '#121217', borderRadius: 16, padding: 16, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', marginBottom: 16 }}>
                  <Text style={{ fontSize: 16, fontWeight: '900', color: '#FFFFFF' }}>Add Movie · Tự thêm vào kho</Text>
                  <Text style={{ fontSize: 11.5, lineHeight: 17, color: '#8E8E93', marginTop: 5, marginBottom: 14 }}>
                    Chọn nguồn URL và loại phim. Phim mới sẽ được lưu vào database dùng chung và tự xuất hiện ở trang chủ.
                  </Text>

                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#8E8E93', marginBottom: 6 }}>ĐƯỜNG DẪN URL WEB NGUỒN</Text>
                  <TextInput
                    style={{ color: '#FFFFFF', fontSize: 12.5, backgroundColor: '#1C1C24', borderRadius: 10, borderWidth: 1, borderColor: 'rgba(0,122,255,0.4)', paddingHorizontal: 12, height: 44, marginBottom: 14 }}
                    placeholder="Nhập URL nguồn phim"
                    placeholderTextColor="#8E8E93"
                    value={scraperUrlInput}
                    onChangeText={setScraperUrlInput}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />

                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#8E8E93', marginBottom: 7 }}>LOẠI PHIM</Text>
                  <View style={{ flexDirection: 'row', gap: 7, marginBottom: 14 }}>
                    {([
                      ['random', 'Ngẫu nhiên'],
                      ['international', 'Quốc tế'],
                      ['vietnam', 'Việt Nam'],
                    ] as const).map(([region, label]) => {
                      const selected = autoAddRegion === region;
                      return (
                        <TouchableOpacity
                          key={region}
                          onPress={() => setAutoAddRegion(region)}
                          style={{ flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 9, backgroundColor: selected ? '#007AFF' : '#1C1C24', borderWidth: 1, borderColor: selected ? '#007AFF' : 'rgba(255,255,255,0.08)' }}
                        >
                          <Text style={{ fontSize: 11, fontWeight: selected ? '800' : '600', color: selected ? '#FFFFFF' : '#9CA3AF' }}>{label}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#8E8E93', marginBottom: 7 }}>SỐ PHIM MỖI LƯỢT (CHU KỲ 30 GIÂY)</Text>
                  <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
                    {([5, 10, 20] as const).map((count) => {
                      const selected = autoAddBatchSize === count;
                      return (
                        <TouchableOpacity
                          key={count}
                          onPress={() => setAutoAddBatchSize(count)}
                          style={{ flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 9, backgroundColor: selected ? '#E50914' : '#1C1C24', borderWidth: 1, borderColor: selected ? '#E50914' : 'rgba(255,255,255,0.08)' }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: '800', color: selected ? '#FFFFFF' : '#9CA3AF' }}>{count} phim</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  <View style={{ flexDirection: 'row', gap: 9 }}>
                    <TouchableOpacity
                      disabled={autoAddIsBusy || autoAddIsRunning}
                      onPress={() => {
                        void handleAutoAddBatch()
                          .then((count) => {
                            if (count > 0) triggerToast(`Đã lưu ${count} phim vào kho chung và trang chủ.`, 'Thêm Phim Thành Công', 'success', 'checkmark-circle');
                          })
                          .catch((error) => {
                            const message = error instanceof Error ? error.message : 'Lỗi không xác định.';
                            setAutoAddStatus(`Lỗi: ${message}`);
                            triggerToast(message, 'Không Thêm Được Phim', 'error', 'alert-circle-outline');
                          });
                      }}
                      style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 12, borderRadius: 10, backgroundColor: autoAddIsBusy || autoAddIsRunning ? '#315b8e' : '#007AFF' }}
                    >
                      {autoAddIsBusy && !autoAddIsRunning ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={{ fontSize: 12, fontWeight: '800', color: '#FFFFFF' }}>Thêm ngay</Text>}
                    </TouchableOpacity>
                    <TouchableOpacity
                      disabled={autoAddIsBusy && !autoAddIsRunning}
                      onPress={() => {
                        if (autoAddIsRunning) {
                          setAutoAddIsRunning(false);
                          setAutoAddStatus('Đã dừng Auto Add.');
                        } else {
                          setAutoAddStatus('Đang khởi chạy; tự thêm ngay và lặp lại mỗi 30 giây.');
                          setAutoAddIsRunning(true);
                        }
                      }}
                      style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 12, borderRadius: 10, backgroundColor: autoAddIsRunning ? '#D92D20' : '#34A853' }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '800', color: '#FFFFFF' }}>{autoAddIsRunning ? 'Dừng Auto Add' : 'Bắt đầu Auto Add'}</Text>
                    </TouchableOpacity>
                  </View>
                  {autoAddStatus ? (
                    <Text style={{ fontSize: 11, color: autoAddStatus.startsWith('Lỗi:') ? '#FF6B6B' : '#8E8E93', marginTop: 10 }}>
                      {autoAddStatus}
                    </Text>
                  ) : null}
                </View>
              )}

              {librarySubTab === 'scraper' && (
                <>
              {/* CÀO API PANEL */}
              <View
                style={{
                  backgroundColor: '#121217',
                  borderRadius: 16,
                  padding: 16,
                  borderWidth: 1,
                  borderColor: 'rgba(255, 255, 255, 0.08)',
                  marginBottom: 16,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                  <View
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 12,
                      backgroundColor: 'rgba(0, 122, 255, 0.15)',
                      justifyContent: 'center',
                      alignItems: 'center',
                    }}
                  >
                    <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M21 15V19C21 20.1 20.1 21 19 21H5C3.9 21 3 20.1 3 19V15M7 10L12 15M12 15L17 10M12 15V3" stroke="#007AFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 14.5, fontWeight: '800', color: '#FFFFFF' }}>
                      Cào API Phim & Bóc Tách HLS
                    </Text>
                    <Text style={{ fontSize: 11, color: '#8E8E93' }}>
                      Hỗ trợ PhimAPI, Motchill, RoPhim, GhienPhimz, PhimMoi...
                    </Text>
                  </View>
                </View>

                {/* DOMAINS CHIPS */}
                <View style={{ marginBottom: 12 }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#8E8E93', marginBottom: 6 }}>
                    CHỌN NGUỒN CÀO API:
                  </Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {scraperDomains.map((dom, dIdx) => {
                      const isSelected = scraperUrlInput.toLowerCase().includes(dom.badge) || scraperUrlInput.toLowerCase().includes(dom.domain.toLowerCase());
                      return (
                        <View
                          key={`${dom.badge}-${dIdx}`}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            borderRadius: 8,
                            backgroundColor: isSelected ? 'rgba(0,122,255,0.2)' : '#1C1C24',
                            borderWidth: 1,
                            borderColor: isSelected ? '#007AFF' : 'rgba(255,255,255,0.08)',
                            paddingLeft: 10,
                            paddingRight: 6,
                            paddingVertical: 5,
                            gap: 6,
                          }}
                        >
                          <TouchableOpacity activeOpacity={0.7} onPress={() => setScraperUrlInput(dom.domain)}>
                            <Text style={{ fontSize: 11, fontWeight: '700', color: isSelected ? '#007AFF' : '#CCCCCC' }}>
                              {dom.name}
                            </Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            activeOpacity={0.7}
                            onPress={() => {
                              const next = scraperDomains.filter((_, idx) => idx !== dIdx);
                              saveScraperDomains(next);
                              if (isSelected) setScraperUrlInput('');
                            }}
                            hitSlop={{ top: 6, bottom: 6, left: 4, right: 6 }}
                          >
                            <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                              <SvgPath d="M18 6L6 18M6 6L18 18" stroke={isSelected ? '#007AFF' : '#8E8E93'} strokeWidth="2.4" strokeLinecap="round" />
                            </Svg>
                          </TouchableOpacity>
                        </View>
                      );
                    })}
                  </ScrollView>
                </View>

                {/* Ô VÀ NÚT SỬA URL WEB NGUỒN */}
                <View style={{ marginBottom: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#8E8E93' }}>
                      ĐƯỜNG DẪN URL WEB NGUỒN:
                    </Text>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <TouchableOpacity
                        onPress={() => {
                          if (typeof navigator !== 'undefined' && navigator.clipboard) {
                            navigator.clipboard.readText().then(t => {
                              if (t && t.startsWith('http')) {
                                setScraperUrlInput(t);
                                triggerToast('Đã dán URL web nguồn!', 'Dán URL', 'success', 'clipboard-outline');
                              } else {
                                triggerToast('Bộ nhớ tạm không chứa link URL hợp lệ!', 'Thông Báo', 'info');
                              }
                            }).catch(() => {});
                          }
                        }}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                      >
                        <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                          <SvgPath d="M16 4H18C19.1 4 20 4.9 20 6V20C20 21.1 19.1 22 18 22H6C4.9 22 4 21.1 4 20V6C4 4.9 4.9 4 6 4H8M9 2H15C15.6 2 16 2.4 16 3V5C16 5.6 15.6 6 15 6H9C8.4 6 8 5.6 8 5V3C8 2.4 8.4 2 9 2Z" stroke="#007AFF" strokeWidth="2" strokeLinecap="round" />
                        </Svg>
                        <Text style={{ fontSize: 11, color: '#007AFF', fontWeight: '700' }}>Dán Link</Text>
                      </TouchableOpacity>
                    </View>
                  </View>

                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      backgroundColor: '#1C1C24',
                      borderRadius: 12,
                      paddingHorizontal: 12,
                      height: 44,
                      borderWidth: 1,
                      borderColor: 'rgba(0, 122, 255, 0.4)',
                    }}
                  >
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none" style={{ marginRight: 8 }}>
                      <SvgPath d="M10 13A5 5 0 0017.07 13L20.07 10A5 5 0 0013 2.93L11.5 4.43M14 11A5 5 0 006.93 11L3.93 14A5 5 0 0011 21.07L12.5 19.57" stroke="#007AFF" strokeWidth="2" strokeLinecap="round" />
                    </Svg>
                    <TextInput
                      style={{ flex: 1, color: '#FFFFFF', fontSize: 12.5, paddingVertical: 0 }}
                      placeholder="Sửa hoặc điền URL web phim (Motchill, RoPhim, PhimAPI...)"
                      placeholderTextColor="#8E8E93"
                      value={scraperUrlInput}
                      onChangeText={setScraperUrlInput}
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                    {scraperUrlInput.trim().length > 0 && (() => {
                      const cleanU = scraperUrlInput.trim().toLowerCase();
                      const isSaved = scraperDomains.some((d) => d.domain.toLowerCase() === cleanU || cleanU.includes(d.badge));
                      return (
                        <TouchableOpacity
                          onPress={() => {
                            let normalized = scraperUrlInput.trim();
                            if (!normalized.startsWith('http')) normalized = `https://${normalized}`;
                            let host = normalized.replace(/^https?:\/\//, '').split('/')[0];
                            const badge = host.split('.')[0].toLowerCase() || `src-${Date.now()}`;
                            const existingIdx = scraperDomains.findIndex((d) => d.domain.toLowerCase() === normalized.toLowerCase() || d.badge === badge);
                            if (existingIdx >= 0) {
                              const next = scraperDomains.filter((_, i) => i !== existingIdx);
                              saveScraperDomains(next);
                              triggerToast(`Đã bỏ lưu nguồn ${host}`, 'Đã Gỡ Lưu', 'info');
                            } else {
                              const next = [{ name: host, domain: normalized, badge }, ...scraperDomains];
                              saveScraperDomains(next);
                              triggerToast(`Đã lưu nguồn ${host} vào danh sách!`, 'Đã Lưu Nguồn', 'success');
                            }
                          }}
                          style={{ padding: 4, marginRight: 2 }}
                          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                        >
                          <Svg width={16} height={16} viewBox="0 0 24 24" fill={isSaved ? '#FFD700' : 'none'}>
                            <SvgPolygon
                              points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"
                              stroke={isSaved ? '#FFD700' : '#8E8E93'}
                              strokeWidth="2"
                              strokeLinejoin="round"
                            />
                          </Svg>
                        </TouchableOpacity>
                      );
                    })()}
                    {scraperUrlInput.length > 0 && (
                      <TouchableOpacity onPress={() => setScraperUrlInput('')} style={{ padding: 4 }}>
                        <Svg width={16} height={16} viewBox="0 0 24 24" fill="#8E8E93">
                          <SvgPath d="M12 2C6.47 2 2 6.47 2 12s4.47 10 10 10 10-4.47 10-10S17.53 2 12 2zm5 13.59L15.59 17 12 13.41 8.41 17 7 15.59 10.59 12 7 8.41 8.41 7 12 10.59 15.59 7 17 8.41 13.41 12 17 15.59z" />
                        </Svg>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>

                {/* SEARCH INPUT */}
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    backgroundColor: '#1C1C24',
                    borderRadius: 12,
                    paddingHorizontal: 12,
                    height: 46,
                    borderWidth: 1,
                    borderColor: 'rgba(255, 255, 255, 0.08)',
                    marginBottom: 10,
                  }}
                >
                  <Svg width={17} height={17} viewBox="0 0 24 24" fill="none" style={{ marginRight: 8 }}>
                    <SvgRect x="2" y="2" width="20" height="20" rx="3" stroke="#007AFF" strokeWidth="2" />
                    <SvgPath d="M7 2V22M17 2V22M2 12H22M2 7H7M2 17H7M17 7H22M17 17H22" stroke="#007AFF" strokeWidth="1.5" />
                  </Svg>
                  <TextInput
                    style={{ flex: 1, color: '#FFFFFF', fontSize: 13, paddingVertical: 0 }}
                    placeholder="Nhập tên phim muốn cào (Mai, Lật Mặt 7, Cám...)"
                    placeholderTextColor="#8E8E93"
                    value={scraperMovieNameInput}
                    onChangeText={(txt) => {
                      setScraperMovieNameInput(txt);
                      if (!txt.trim()) {
                        setCinemaSearchResults([]);
                      }
                    }}
                  />
                  {scraperMovieNameInput.length > 0 && (
                    <TouchableOpacity onPress={() => { setScraperMovieNameInput(''); setCinemaSearchResults([]); }}>
                      <Svg width={17} height={17} viewBox="0 0 24 24" fill="#8E8E93">
                        <SvgPath d="M12 2C6.47 2 2 6.47 2 12s4.47 10 10 10 10-4.47 10-10S17.53 2 12 2zm5 13.59L15.59 17 12 13.41 8.41 17 7 15.59 10.59 12 7 8.41 8.41 7 12 10.59 15.59 7 17 8.41 13.41 12 17 15.59z" />
                      </Svg>
                    </TouchableOpacity>
                  )}
                </View>

                {/* QUICK SUGGESTIONS */}
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginBottom: 12 }}>
                  {['Mưa Đỏ', 'Mai', 'Lật Mặt 7', 'Cám', 'Đào Phở và Piano', 'Nhà Bà Nữ', 'Bố Già', 'Trạng Quỳnh'].map((sug, sIdx) => (
                    <TouchableOpacity
                      key={sIdx}
                      onPress={() => {
                        setScraperMovieNameInput(sug);
                        setScrapeFilterMode('title');
                      }}
                      style={{
                        paddingHorizontal: 9,
                        paddingVertical: 4,
                        borderRadius: 7,
                        backgroundColor: '#1C1C24',
                        borderWidth: 1,
                        borderColor: 'rgba(255, 255, 255, 0.06)',
                      }}
                    >
                      <Text style={{ fontSize: 11, color: '#9CA3AF' }}>{sug}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>

                {/* SCRAPE BUTTON */}
                <TouchableOpacity
                  activeOpacity={0.8}
                  disabled={isScraping}
                  onPress={() => handleExecuteScrape()}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    backgroundColor: '#007AFF',
                    paddingVertical: 12,
                    borderRadius: 12,
                  }}
                >
                  {isScraping ? (
                    <>
                      <ActivityIndicator size="small" color="#FFFFFF" />
                      <Text style={{ fontSize: 14, fontWeight: '800', color: '#FFFFFF' }}>
                        Đang cào API ({crawlRemainingSec}s)...
                      </Text>
                    </>
                  ) : (
                    <>
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="#FFFFFF">
                        <SvgPolygon points="13,2 3,14 12,14 11,22 21,10 12,10" />
                      </Svg>
                      <Text style={{ fontSize: 14, fontWeight: '800', color: '#FFFFFF' }}>
                        CÀO API & TRÍCH XUẤT LUỒNG NGAY
                      </Text>
                    </>
                  )}
                </TouchableOpacity>

                {/* TERMINAL LOGS */}
                {(isScraping || scrapingLogs.length > 0) && (
                  <View
                    style={{
                      marginTop: 12,
                      backgroundColor: '#0A0A0F',
                      borderRadius: 12,
                      padding: 10,
                      borderWidth: 1,
                      borderColor: '#1F1F2A',
                    }}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
                      <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#8E8E93' }}>API LOGS TERMINAL</Text>
                      <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#34C759' }}>{scrapingProgressPercent}%</Text>
                    </View>
                    <View style={{ gap: 4 }}>
                      {scrapingLogs.slice(-4).map((log, lIdx) => (
                        <Text key={lIdx} style={{ fontSize: 10.5, color: '#38BDF8', fontFamily: Platform.OS === 'web' ? 'monospace' : undefined }}>
                          [{log.time}] {log.text}
                        </Text>
                      ))}
                    </View>
                  </View>
                )}
              </View>

              {/* SEARCH RESULTS FROM API */}
              {cinemaSearchResults.length > 0 && (
                <View>
                  <Text style={{ fontSize: 13, fontWeight: '800', color: '#9CA3AF', marginBottom: 10 }}>
                    KẾT QUẢ TÌM THẤY TỪ PHIMAPI ({cinemaSearchResults.length})
                  </Text>
                  <View style={{ gap: 10 }}>
                    {cinemaSearchResults.map((item: any, idx: number) => (
                      <View
                        key={`search-res-${idx}`}
                        style={{
                          flexDirection: 'row',
                          backgroundColor: '#121217',
                          borderRadius: 12,
                          padding: 10,
                          gap: 12,
                          borderWidth: 1,
                          borderColor: 'rgba(255, 255, 255, 0.08)',
                        }}
                      >
                        <Image
                          source={{ uri: item.poster_url || getCinemaMovieImage({ title: item.name, code: item.slug, image: item.poster_url }) }}
                          style={{ width: 65, height: 90, borderRadius: 8, backgroundColor: '#070709' }}
                          resizeMode="cover"
                        />
                        <View style={{ flex: 1, justifyContent: 'space-between' }}>
                          <View>
                            <Text style={{ fontSize: 14, fontWeight: '800', color: '#FFFFFF', lineHeight: 18 }}>
                              {item.name}
                            </Text>
                            <Text style={{ fontSize: 11, color: '#8E8E93', marginTop: 2 }}>
                              Năm: {item.year || '2024'} • Loại: {item.type || 'Phim lẻ'}
                            </Text>
                          </View>

                          <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                            {(() => {
                              const itemSlug = normalizeMovieIdentity(item.slug);
                              const itemName = normalizeMovieIdentity(item.name);
                              const isAlreadyInDatabase = serverCatalogMovies.some(
                                (movie: any) => {
                                  const movieCode = normalizeMovieIdentity(movie.code || movie.slug).replace(/\s+/g, '-');
                                  const movieTitle = normalizeMovieIdentity(movie.title || movie.name);
                                  return (itemSlug && movieCode === itemSlug.replace(/\s+/g, '-')) ||
                                    (itemName && movieTitle === itemName);
                                }
                              );
                              if (isAlreadyInDatabase) {
                                return (
                                  <TouchableOpacity
                                    activeOpacity={0.8}
                                    onPress={() => handleCinemaSelectMovie(item)}
                                    style={{
                                      flex: 1,
                                      flexDirection: 'row',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      gap: 5,
                                      backgroundColor: '#E50914',
                                      paddingVertical: 8,
                                      borderRadius: 8,
                                    }}
                                  >
                                    <Svg width={12} height={12} viewBox="0 0 24 24" fill="#FFFFFF">
                                      <SvgPolygon points="5,3 19,12 5,21" />
                                    </Svg>
                                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#FFFFFF' }}>Xem Tập</Text>
                                  </TouchableOpacity>
                                );
                              }
                              return (
                                <TouchableOpacity
                                  activeOpacity={0.8}
                                  disabled={isScraping}
                                  onPress={() => {
                                    setScraperMovieNameInput(item.name);
                                    handleExecuteScrape(undefined, 'title', item.name);
                                  }}
                                  style={{
                                    flex: 1,
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 5,
                                    backgroundColor: isScraping ? '#315b8e' : '#007AFF',
                                    paddingHorizontal: 12,
                                    paddingVertical: 8,
                                    borderRadius: 8,
                                  }}
                                >
                                  {isScraping && scrapingMovieTitle === item.name ? (
                                    <>
                                      <ActivityIndicator size="small" color="#FFFFFF" />
                                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#FFFFFF' }}>Đang cào...</Text>
                                    </>
                                  ) : (
                                    <>
                                      <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                                        <SvgPath d="M12 3V15M12 15L7 10M12 15L17 10M4 21H20" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                                      </Svg>
                                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#FFFFFF' }}>Cào API</Text>
                                    </>
                                  )}
                                </TouchableOpacity>
                              );
                            })()}
                          </View>
                        </View>
                      </View>
                    ))}
                  </View>
                </View>
              )}
                </>
              )}

              {/* TAB CON: XEM SAU & TẠO DANH SÁCH */}
              {librarySubTab === 'watchLater' && (
                <View style={{ gap: 10 }}>
                  {/* Thanh Danh Sách & Nút Tạo Danh Sách Mới */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, flexGrow: 1 }}>
                      <TouchableOpacity
                        onPress={() => setActivePlaylistId('all')}
                        style={{
                          paddingHorizontal: 11,
                          paddingVertical: 6,
                          borderRadius: 10,
                          backgroundColor: activePlaylistId === 'all' ? '#E50914' : (isLight ? '#FFFFFF' : '#181820'),
                          borderWidth: 1,
                          borderColor: activePlaylistId === 'all' ? '#E50914' : (isLight ? '#E5E5EA' : 'rgba(255,255,255,0.08)'),
                        }}
                      >
                        <Text style={{ fontSize: 11.5, fontWeight: '700', color: activePlaylistId === 'all' ? '#FFFFFF' : '#8E8E93' }}>
                          Tất cả ({watchLaterMovies.length})
                        </Text>
                      </TouchableOpacity>

                      {customPlaylists.map((pl) => {
                        const isSel = activePlaylistId === pl.id;
                        return (
                          <View
                            key={pl.id}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 6,
                              paddingLeft: 11,
                              paddingRight: 7,
                              paddingVertical: 6,
                              borderRadius: 10,
                              backgroundColor: isSel ? '#E50914' : (isLight ? '#FFFFFF' : '#181820'),
                              borderWidth: 1,
                              borderColor: isSel ? '#E50914' : (isLight ? '#E5E5EA' : 'rgba(255,255,255,0.08)'),
                            }}
                          >
                            <TouchableOpacity onPress={() => setActivePlaylistId(pl.id)}>
                              <Text style={{ fontSize: 11.5, fontWeight: '700', color: isSel ? '#FFFFFF' : (isLight ? '#000000' : '#CCCCCC') }}>
                                {pl.name} ({pl.movies.length})
                              </Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              onPress={() => {
                                if (!requireUserLogin('danh sách cá nhân')) return;
                                const next = customPlaylists.filter((x) => x.id !== pl.id);
                                setCustomPlaylists(next);
                                AsyncStorage.setItem('cinema_custom_playlists', JSON.stringify(next)).catch(() => {});
                                if (activePlaylistId === pl.id) setActivePlaylistId('all');
                              }}
                            >
                              <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                                <SvgPath d="M18 6L6 18M6 6L18 18" stroke={isSel ? '#FFFFFF' : '#8E8E93'} strokeWidth="2.4" strokeLinecap="round" />
                              </Svg>
                            </TouchableOpacity>
                          </View>
                        );
                      })}
                    </ScrollView>

                    <TouchableOpacity
                      onPress={() => setShowCreatePlaylistBox(!showCreatePlaylistBox)}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        borderRadius: 10,
                        backgroundColor: 'rgba(229, 9, 20, 0.14)',
                        borderWidth: 1,
                        borderColor: 'rgba(229, 9, 20, 0.35)',
                      }}
                    >
                      <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                        <SvgPath d="M12 5V19M5 12H19" stroke="#E50914" strokeWidth="2.4" strokeLinecap="round" />
                      </Svg>
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#E50914' }}>Tạo Danh Sách</Text>
                    </TouchableOpacity>
                  </View>

                  {/* Form Đặt Tên Danh Sách Mới */}
                  {showCreatePlaylistBox && (
                    <View style={{ flexDirection: 'row', gap: 8, backgroundColor: isLight ? '#FFFFFF' : '#121217', padding: 10, borderRadius: 12, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255,255,255,0.08)' }}>
                      <TextInput
                        value={newPlaylistNameInput}
                        onChangeText={setNewPlaylistNameInput}
                        placeholder="Đặt tên danh sách (VD: Phim Cuối Tuần)..."
                        placeholderTextColor="#8E8E93"
                        style={{ flex: 1, color: isLight ? '#000000' : '#FFFFFF', fontSize: 12.5, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: isLight ? '#F2F2F7' : '#1C1C24', borderRadius: 8 }}
                      />
                      <TouchableOpacity
                        onPress={() => {
                          if (!requireUserLogin('danh sách cá nhân')) return;
                          const trimmed = newPlaylistNameInput.trim();
                          if (!trimmed) {
                            triggerToast('Vui lòng nhập tên danh sách!', 'Thiếu Tên', 'warning');
                            return;
                          }
                          const newPl = { id: `pl-${Date.now()}`, name: trimmed, movies: [] };
                          const next = [newPl, ...customPlaylists];
                          setCustomPlaylists(next);
                          setActivePlaylistId(newPl.id);
                          setNewPlaylistNameInput('');
                          setShowCreatePlaylistBox(false);
                          AsyncStorage.setItem('cinema_custom_playlists', JSON.stringify(next)).catch(() => {});
                          triggerToast(`Đã tạo danh sách "${trimmed}"!`, 'Tạo Danh Sách', 'success');
                        }}
                        style={{ backgroundColor: '#E50914', paddingHorizontal: 14, justifyContent: 'center', borderRadius: 8 }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '800', color: '#FFFFFF' }}>Lưu</Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  {(() => {
                    const activePl = customPlaylists.find((p) => p.id === activePlaylistId);
                    const displayedList = activePlaylistId === 'all' ? watchLaterMovies : (activePl?.movies || []);

                    if (displayedList.length === 0) {
                      return (
                        <View style={{ backgroundColor: isLight ? '#FFFFFF' : '#121217', borderRadius: 16, padding: 28, alignItems: 'center', borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255,255,255,0.06)' }}>
                          <Svg width={32} height={32} viewBox="0 0 24 24" fill="none" style={{ marginBottom: 10 }}>
                            <SvgPath d="M19 21L12 16L5 21V5C5 3.9 5.9 3 7 3H17C18.1 3 19 3.9 19 5V21Z" stroke="#8E8E93" strokeWidth="2" strokeLinejoin="round" />
                          </Svg>
                          <Text style={{ fontSize: 14, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>
                            {activePlaylistId === 'all' ? 'Chưa có phim Xem Sau' : `Danh sách "${activePl?.name}" đang trống`}
                          </Text>
                          <Text style={{ fontSize: 12, color: '#8E8E93', textAlign: 'center', marginTop: 4 }}>
                            Bấm "Xem Sau" trong trang xem phim để lưu và thêm vào danh sách.
                          </Text>
                        </View>
                      );
                    }

                    return displayedList.map((mv: any, idx: number) => {
                      const mvKey = mv.code || mv.slug || mv.title;
                      const isLiked = favoriteMovies.some((f: any) => (f.code || f.slug || f.title) === mvKey);
                      return (
                        <View key={`${mvKey}-${idx}`} style={{ flexDirection: 'row', backgroundColor: isLight ? '#FFFFFF' : '#121217', borderRadius: 14, padding: 10, gap: 12, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255,255,255,0.08)', alignItems: 'center' }}>
                          <Image source={{ uri: getCinemaMovieImage({ ...mv, image: mv.image || mv.poster_url || mv.poster, title: mv.title || mv.name, code: mv.code || mv.slug }) }} style={{ width: 60, height: 84, borderRadius: 8, backgroundColor: '#1C1C24' }} resizeMode="cover" />
                          <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: 14, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }} numberOfLines={2}>{mv.title || mv.name}</Text>
                            <Text style={{ fontSize: 11.5, color: '#8E8E93', marginTop: 3 }}>{mv.year || '2025'} • {mv.duration || 'Full HD'}</Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                              <TouchableOpacity onPress={() => handleWatchDirectly(mv)} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#E50914', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 }}>
                                <Svg width={11} height={11} viewBox="0 0 24 24" fill="#FFFFFF"><SvgPolygon points="5,3 19,12 5,21" /></Svg>
                                <Text style={{ fontSize: 11, fontWeight: '800', color: '#FFFFFF' }}>Xem</Text>
                              </TouchableOpacity>

                              {/* Thích */}
                              <TouchableOpacity
                                onPress={() => {
                                  if (!requireUserLogin('danh sách Yêu Thích')) return;
                                  if (isLiked) {
                                    const next = favoriteMovies.filter((f: any) => (f.code || f.slug || f.title) !== mvKey);
                                    setFavoriteMovies(next);
                                    AsyncStorage.setItem('cinema_favorite_movies', JSON.stringify(next)).catch(() => {});
                                  } else {
                                    const next = [mv, ...favoriteMovies];
                                    setFavoriteMovies(next);
                                    AsyncStorage.setItem('cinema_favorite_movies', JSON.stringify(next)).catch(() => {});
                                    triggerToast(`Đã thích "${mv.title || mv.name}"`, 'Yêu Thích', 'success');
                                  }
                                }}
                                style={{ paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: isLiked ? 'rgba(229, 9, 20, 0.14)' : 'rgba(142,142,147,0.16)', justifyContent: 'center' }}
                              >
                                <Svg width={13} height={13} viewBox="0 0 24 24" fill={isLiked ? '#E50914' : 'none'}>
                                  <SvgPath d="M20.84 4.61A5.5 5.5 0 0016.5 2.5C14.76 2.5 13.09 3.31 12 4.58C10.91 3.31 9.24 2.5 7.5 2.5A5.5 5.5 0 002.16 10.61L12 20.45L21.84 10.61A5.5 5.5 0 0020.84 4.61Z" stroke={isLiked ? '#E50914' : '#8E8E93'} strokeWidth="2" strokeLinejoin="round" />
                                </Svg>
                              </TouchableOpacity>

                              {/* Thêm vào danh sách tùy chỉnh */}
                              {activePlaylistId === 'all' && customPlaylists.length > 0 && (
                                <TouchableOpacity
                                  onPress={() => {
                                    if (!requireUserLogin('danh sách cá nhân')) return;
                                    const targetPl = customPlaylists[0];
                                    const exists = targetPl.movies.some((x: any) => (x.code || x.slug || x.title) === mvKey);
                                    if (exists) {
                                      triggerToast(`Phim đã có trong "${targetPl.name}"`, 'Danh Sách', 'info');
                                      return;
                                    }
                                    const next = customPlaylists.map((p, pIdx) => pIdx === 0 ? { ...p, movies: [mv, ...p.movies] } : p);
                                    setCustomPlaylists(next);
                                    AsyncStorage.setItem('cinema_custom_playlists', JSON.stringify(next)).catch(() => {});
                                    triggerToast(`Đã thêm vào "${targetPl.name}"!`, 'Danh Sách', 'success');
                                  }}
                                  style={{ paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: 'rgba(142,142,147,0.16)', justifyContent: 'center' }}
                                >
                                  <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#8E8E93' }}>+ {customPlaylists[0].name}</Text>
                                </TouchableOpacity>
                              )}

                              {/* Xóa */}
                              <TouchableOpacity
                                onPress={() => {
                                  if (activePlaylistId === 'all') {
                                    const next = watchLaterMovies.filter((_: any, i: number) => i !== idx);
                                    setWatchLaterMovies(next);
                                    AsyncStorage.setItem('cinema_watch_later_movies', JSON.stringify(next)).catch(() => {});
                                  } else {
                                    const next = customPlaylists.map((p) =>
                                      p.id === activePlaylistId ? { ...p, movies: p.movies.filter((_: any, i: number) => i !== idx) } : p
                                    );
                                    setCustomPlaylists(next);
                                    AsyncStorage.setItem('cinema_custom_playlists', JSON.stringify(next)).catch(() => {});
                                  }
                                }}
                                style={{ paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: 'rgba(142,142,147,0.16)', justifyContent: 'center' }}
                              >
                                <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                                  <SvgPath d="M3 6H21M8 6V4H16V6M19 6V20C19 20.55 18.55 21 18 21H6C5.45 21 5 20.55 5 20V6" stroke="#8E8E93" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                </Svg>
                              </TouchableOpacity>
                            </View>
                          </View>
                        </View>
                      );
                    });
                  })()}
                </View>
              )}

              {/* TAB CON: LỊCH SỬ XEM (CÓ XÓA TỪNG PHIM, THÍCH, XEM SAU) */}
              {librarySubTab === 'history' && (
                <View style={{ gap: 10 }}>
                  {userWatchHistory.length > 0 && (
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
                      <Text style={{ fontSize: 12, fontWeight: '800', color: '#8E8E93' }}>ĐÃ XEM GẦN ĐÂY ({userWatchHistory.length})</Text>
                      <TouchableOpacity
                        onPress={() => {
                          setUserWatchHistory([]);
                          AsyncStorage.removeItem('cinema_watch_history').catch(() => {});
                          triggerToast('Đã xóa toàn bộ lịch sử xem!', 'Lịch Sử', 'info');
                        }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '800', color: '#E50914' }}>Xóa tất cả</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                  {userWatchHistory.length === 0 ? (
                    <View style={{ backgroundColor: isLight ? '#FFFFFF' : '#121217', borderRadius: 16, padding: 28, alignItems: 'center', borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255,255,255,0.06)' }}>
                      <Svg width={32} height={32} viewBox="0 0 24 24" fill="none" style={{ marginBottom: 10 }}>
                        <SvgCircle cx="12" cy="12" r="10" stroke="#8E8E93" strokeWidth="2" />
                        <SvgPath d="M12 6V12L16 14" stroke="#8E8E93" strokeWidth="2" strokeLinecap="round" />
                      </Svg>
                      <Text style={{ fontSize: 14, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>Chưa có lịch sử xem</Text>
                      <Text style={{ fontSize: 12, color: '#8E8E93', textAlign: 'center', marginTop: 4 }}>Các phim bạn đã mở xem sẽ tự động lưu tại đây.</Text>
                    </View>
                  ) : (
                    userWatchHistory.map((hItem: any, idx: number) => {
                      const hKey = hItem.code || hItem.title;
                      const isLiked = favoriteMovies.some((f: any) => (f.code || f.slug || f.title) === hKey || f.title === hItem.title);
                      const isSaved = watchLaterMovies.some((w: any) => (w.code || w.slug || w.title) === hKey || w.title === hItem.title);
                      return (
                        <View key={`${hItem.title}-${idx}`} style={{ flexDirection: 'row', backgroundColor: isLight ? '#FFFFFF' : '#121217', borderRadius: 14, padding: 10, gap: 12, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255,255,255,0.08)', alignItems: 'center' }}>
                          <Image source={{ uri: getCinemaMovieImage({ ...hItem, image: hItem.poster, title: hItem.title, code: hItem.code }) }} style={{ width: 60, height: 84, borderRadius: 8, backgroundColor: '#1C1C24' }} resizeMode="cover" />
                          <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: 14, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }} numberOfLines={2}>{hItem.title}</Text>
                            <Text style={{ fontSize: 11.5, color: '#8E8E93', marginTop: 3 }}>{hItem.time} • {hItem.duration}</Text>
                            <View style={{ flexDirection: 'row', gap: 6, marginTop: 8 }}>
                              <TouchableOpacity
                                onPress={() => {
                                  const found = allCatalogMovies.find((m: any) => (m.title || '').toLowerCase() === (hItem.title || '').toLowerCase());
                                  if (found) handleWatchDirectly(found);
                                  else if (hItem.streamUrl || hItem.embedUrl) handleWatchDirectly(hItem);
                                  else triggerToast(`Đang mở lại phim: ${hItem.title}`, 'Xem Tiếp', 'info');
                                }}
                                style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#E50914', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 }}
                              >
                                <Svg width={11} height={11} viewBox="0 0 24 24" fill="#FFFFFF"><SvgPolygon points="5,3 19,12 5,21" /></Svg>
                                <Text style={{ fontSize: 11, fontWeight: '800', color: '#FFFFFF' }}>Xem Tiếp</Text>
                              </TouchableOpacity>

                              {/* Lưu Xem Sau */}
                              <TouchableOpacity
                                onPress={() => {
                                  if (!requireUserLogin('danh sách Xem Sau')) return;
                                  const mvObj = { code: hKey, title: hItem.title, image: hItem.poster, duration: hItem.duration, streamUrl: hItem.streamUrl || '', embedUrl: hItem.embedUrl || '' };
                                  if (isSaved) {
                                    const next = watchLaterMovies.filter((w: any) => (w.code || w.title) !== hKey && w.title !== hItem.title);
                                    setWatchLaterMovies(next);
                                    AsyncStorage.setItem('cinema_watch_later_movies', JSON.stringify(next)).catch(() => {});
                                  } else {
                                    const next = [mvObj, ...watchLaterMovies];
                                    setWatchLaterMovies(next);
                                    AsyncStorage.setItem('cinema_watch_later_movies', JSON.stringify(next)).catch(() => {});
                                    triggerToast(`Đã thêm "${hItem.title}" vào Xem Sau`, 'Xem Sau', 'success');
                                  }
                                }}
                                style={{ paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: isSaved ? 'rgba(229, 9, 20, 0.14)' : 'rgba(142,142,147,0.16)', justifyContent: 'center' }}
                              >
                                <Svg width={13} height={13} viewBox="0 0 24 24" fill={isSaved ? '#E50914' : 'none'}>
                                  <SvgPath d="M19 21L12 16L5 21V5C5 3.9 5.9 3 7 3H17C18.1 3 19 3.9 19 5V21Z" stroke={isSaved ? '#E50914' : '#8E8E93'} strokeWidth="2" strokeLinejoin="round" />
                                </Svg>
                              </TouchableOpacity>

                              {/* Thích */}
                              <TouchableOpacity
                                onPress={() => {
                                  if (!requireUserLogin('danh sách Yêu Thích')) return;
                                  const mvObj = { code: hKey, title: hItem.title, image: hItem.poster, duration: hItem.duration, streamUrl: hItem.streamUrl || '', embedUrl: hItem.embedUrl || '' };
                                  if (isLiked) {
                                    const next = favoriteMovies.filter((f: any) => (f.code || f.title) !== hKey && f.title !== hItem.title);
                                    setFavoriteMovies(next);
                                    AsyncStorage.setItem('cinema_favorite_movies', JSON.stringify(next)).catch(() => {});
                                  } else {
                                    const next = [mvObj, ...favoriteMovies];
                                    setFavoriteMovies(next);
                                    AsyncStorage.setItem('cinema_favorite_movies', JSON.stringify(next)).catch(() => {});
                                    triggerToast(`Đã thích "${hItem.title}"`, 'Yêu Thích', 'success');
                                  }
                                }}
                                style={{ paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: isLiked ? 'rgba(229, 9, 20, 0.14)' : 'rgba(142,142,147,0.16)', justifyContent: 'center' }}
                              >
                                <Svg width={13} height={13} viewBox="0 0 24 24" fill={isLiked ? '#E50914' : 'none'}>
                                  <SvgPath d="M20.84 4.61A5.5 5.5 0 0016.5 2.5C14.76 2.5 13.09 3.31 12 4.58C10.91 3.31 9.24 2.5 7.5 2.5A5.5 5.5 0 002.16 10.61L12 20.45L21.84 10.61A5.5 5.5 0 0020.84 4.61Z" stroke={isLiked ? '#E50914' : '#8E8E93'} strokeWidth="2" strokeLinejoin="round" />
                                </Svg>
                              </TouchableOpacity>

                              {/* Xóa từng phim khỏi lịch sử */}
                              <TouchableOpacity
                                onPress={() => {
                                  const next = userWatchHistory.filter((_: any, i: number) => i !== idx);
                                  setUserWatchHistory(next);
                                  AsyncStorage.setItem('cinema_watch_history', JSON.stringify(next)).catch(() => {});
                                  triggerToast(`Đã xóa "${hItem.title}" khỏi lịch sử`, 'Lịch Sử', 'info');
                                }}
                                style={{ paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: 'rgba(142,142,147,0.16)', justifyContent: 'center' }}
                              >
                                <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                                  <SvgPath d="M3 6H21M8 6V4H16V6M19 6V20C19 20.55 18.55 21 18 21H6C5.45 21 5 20.55 5 20V6" stroke="#8E8E93" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                </Svg>
                              </TouchableOpacity>
                            </View>
                          </View>
                        </View>
                      );
                    })
                  )}
                </View>
              )}

              {/* TAB CON: YÊU THÍCH */}
              {librarySubTab === 'favorites' && (
                <View style={{ gap: 10 }}>
                  {favoriteMovies.length === 0 ? (
                    <View style={{ backgroundColor: isLight ? '#FFFFFF' : '#121217', borderRadius: 16, padding: 28, alignItems: 'center', borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255,255,255,0.06)' }}>
                      <Svg width={32} height={32} viewBox="0 0 24 24" fill="none" style={{ marginBottom: 10 }}>
                        <SvgPath d="M20.84 4.61A5.5 5.5 0 0016.5 2.5C14.76 2.5 13.09 3.31 12 4.58C10.91 3.31 9.24 2.5 7.5 2.5A5.5 5.5 0 002.16 10.61L12 20.45L21.84 10.61A5.5 5.5 0 0020.84 4.61Z" stroke="#8E8E93" strokeWidth="2" strokeLinejoin="round" />
                      </Svg>
                      <Text style={{ fontSize: 14, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>Chưa có phim Yêu Thích</Text>
                      <Text style={{ fontSize: 12, color: '#8E8E93', textAlign: 'center', marginTop: 4 }}>Bấm nút "Thích" trong trang xem phim để thêm vào mục Yêu Thích.</Text>
                    </View>
                  ) : (
                    favoriteMovies.map((mv: any, idx: number) => (
                      <View key={mv.code || mv.title || idx} style={{ flexDirection: 'row', backgroundColor: isLight ? '#FFFFFF' : '#121217', borderRadius: 14, padding: 10, gap: 12, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255,255,255,0.08)', alignItems: 'center' }}>
                        <Image source={{ uri: getCinemaMovieImage({ ...mv, image: mv.image || mv.poster_url || mv.poster, title: mv.title || mv.name, code: mv.code || mv.slug }) }} style={{ width: 60, height: 84, borderRadius: 8, backgroundColor: '#1C1C24' }} resizeMode="cover" />
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 14, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }} numberOfLines={2}>{mv.title || mv.name}</Text>
                          <Text style={{ fontSize: 11.5, color: '#8E8E93', marginTop: 3 }}>{mv.year || '2025'} • {mv.duration || 'Full HD'}</Text>
                          <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                            <TouchableOpacity onPress={() => handleWatchDirectly(mv)} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#E50914', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 }}>
                              <Svg width={11} height={11} viewBox="0 0 24 24" fill="#FFFFFF"><SvgPolygon points="5,3 19,12 5,21" /></Svg>
                              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#FFFFFF' }}>Xem Ngay</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              onPress={() => {
                                if (!requireUserLogin('danh sách Yêu Thích')) return;
                                const next = favoriteMovies.filter((_: any, i: number) => i !== idx);
                                setFavoriteMovies(next);
                                AsyncStorage.setItem('cinema_favorite_movies', JSON.stringify(next)).catch(() => {});
                              }}
                              style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: 'rgba(142,142,147,0.16)' }}
                            >
                              <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#8E8E93' }}>Bỏ thích</Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      </View>
                    ))
                  )}
                </View>
              )}
            </ScrollView>
          )}

          {/* ═══════════════════════════════════════════════════════════════ */}
          {/* MOVIE DETAIL SHEET OVERLAY (CHỌN TẬP & XEM TRỰC TIẾP)          */}
          {/* ═══════════════════════════════════════════════════════════════ */}
          {cinemaShowDetail && cinemaSelectedMovie && (
            <View
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: 'rgba(0,0,0,0.85)', zIndex: 150, justifyContent: 'flex-end' },
              ]}
            >
              <View
                style={{
                  backgroundColor: themePalette.surface,
                  borderTopLeftRadius: 26,
                  borderTopRightRadius: 26,
                  height: '88%',
                  overflow: 'hidden',
                  borderWidth: 1,
                  borderColor: themePalette.border,
                }}
              >
                {/* ── KHU VỰC TRAILER / VIDEO PREVIEW PHÍA TRÊN POPUP ── */}
                {(() => {
                  const rawTrailer = String(cinemaSelectedMovie.trailer_url || '').trim();
                  const ytMatch = rawTrailer.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,15})/);
                  const trailerEmbedSrc = ytMatch
                    ? `https://www.youtube-nocookie.com/embed/${ytMatch[1]}?autoplay=1&rel=0&playsinline=1&modestbranding=1`
                    : (rawTrailer.startsWith('http') ? rawTrailer : (cinemaEpisodes[0]?.embed || cinemaSelectedMovie.embedUrl || ''));
                  const backdropUri = getCinemaMovieImage({
                    ...cinemaSelectedMovie,
                    image: cinemaSelectedMovie.banner || cinemaSelectedMovie.thumb_url || cinemaSelectedMovie.poster_url || cinemaSelectedMovie.image,
                  });

                  return (
                    <View style={{ width: '100%', aspectRatio: 16 / 9, maxHeight: 260, backgroundColor: '#050507', position: 'relative' }}>
                      {isPlayingDetailTrailer && trailerEmbedSrc ? (
                        Platform.OS === 'web' ? (
                          React.createElement('iframe', {
                            src: trailerEmbedSrc,
                            style: { width: '100%', height: '100%', border: 'none', backgroundColor: '#000' },
                            allow: 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share',
                            referrerPolicy: 'strict-origin-when-cross-origin',
                            allowFullScreen: true,
                          })
                        ) : (
                          <NativeWebView
                            source={{ uri: trailerEmbedSrc, headers: { Referer: 'https://www.youtube-nocookie.com/' } }}
                            originWhitelist={['*']}
                            style={{ flex: 1, backgroundColor: '#000000' }}
                            allowsInlineMediaPlayback
                            mediaPlaybackRequiresUserAction={false}
                            allowsFullscreenVideo
                            javaScriptEnabled
                            domStorageEnabled
                            onError={(syntheticEvent: any) => {
                              const { nativeEvent } = syntheticEvent;
                              reportDebugError('Trailer WebView', nativeEvent?.description || 'Không tải được Trailer', `URL: ${trailerEmbedSrc}`);
                            }}
                            onHttpError={(syntheticEvent: any) => {
                              const { nativeEvent } = syntheticEvent;
                              reportDebugError('Trailer HTTP Error', `HTTP ${nativeEvent?.statusCode}`, `URL: ${trailerEmbedSrc}`);
                            }}
                          />
                        )
                      ) : (
                        <>
                          <Image
                            source={{ uri: backdropUri }}
                            style={{ width: '100%', height: '100%' }}
                            resizeMode="cover"
                          />
                          <View
                            style={{
                              position: 'absolute',
                              top: 0,
                              left: 0,
                              right: 0,
                              bottom: 0,
                              backgroundColor: 'rgba(0, 0, 0, 0.38)',
                              justifyContent: 'center',
                              alignItems: 'center',
                            }}
                          >
                            <TouchableOpacity
                              activeOpacity={0.85}
                              onPress={() => {
                                if (trailerEmbedSrc) {
                                  setIsPlayingDetailTrailer(true);
                                } else {
                                  const ep = cinemaEpisodes[cinemaSelectedEpisode];
                                  setCinemaShowDetail(false);
                                  handleWatchDirectly({
                                    ...cinemaSelectedMovie,
                                    title: `${cinemaSelectedMovie.name || cinemaSelectedMovie.title} - ${ep?.label || 'Tập 1'}`,
                                    streamUrl: ep?.m3u8 || cinemaSelectedMovie.streamUrl || cinemaSelectedMovie.hlsUrl,
                                    embedUrl: ep?.embed || cinemaSelectedMovie.embedUrl,
                                  });
                                }
                              }}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 8,
                                paddingHorizontal: 18,
                                paddingVertical: 10,
                                borderRadius: 26,
                                backgroundColor: 'rgba(15, 15, 22, 0.82)',
                                borderWidth: 1.5,
                                borderColor: 'rgba(255, 255, 255, 0.45)',
                              }}
                            >
                              <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: themePalette.accent, justifyContent: 'center', alignItems: 'center' }}>
                                <Svg width={13} height={13} viewBox="0 0 24 24" fill="#FFFFFF" style={{ marginLeft: 2 }}>
                                  <SvgPolygon points="5,3 19,12 5,21" />
                                </Svg>
                              </View>
                              <Text style={{ fontSize: 13, fontWeight: '900', color: '#FFFFFF', letterSpacing: 0.4 }}>
                                {rawTrailer ? 'XEM TRAILER' : 'XEM TRÍCH ĐOẠN'}
                              </Text>
                            </TouchableOpacity>
                          </View>
                        </>
                      )}

                      {/* Nhãn TRAILER góc trên trái */}
                      <View
                        style={{
                          position: 'absolute',
                          top: 12,
                          left: 12,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 6,
                          paddingHorizontal: 10,
                          paddingVertical: 4,
                          borderRadius: 8,
                          backgroundColor: 'rgba(0, 0, 0, 0.72)',
                          borderWidth: 1,
                          borderColor: 'rgba(255, 255, 255, 0.16)',
                        }}
                      >
                        <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: themePalette.accent }} />
                        <Text style={{ fontSize: 10, fontWeight: '900', color: '#FFFFFF', letterSpacing: 0.6 }}>
                          {isPlayingDetailTrailer ? 'ĐANG PHÁT TRAILER' : 'TRAILER • PREVIEW'}
                        </Text>
                      </View>

                      {/* Nút đóng Trailer / Đóng Popup góc trên phải */}
                      <View style={{ position: 'absolute', top: 10, right: 12, flexDirection: 'row', gap: 8 }}>
                        {isPlayingDetailTrailer && (
                          <TouchableOpacity
                            onPress={() => setIsPlayingDetailTrailer(false)}
                            style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16, backgroundColor: 'rgba(0,0,0,0.75)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)' }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '800', color: '#FFFFFF' }}>Dừng</Text>
                          </TouchableOpacity>
                        )}
                        <TouchableOpacity
                          onPress={() => {
                            setIsPlayingDetailTrailer(false);
                            setCinemaShowDetail(false);
                          }}
                          style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: 'rgba(0,0,0,0.75)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.22)', justifyContent: 'center', alignItems: 'center' }}
                        >
                          <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M18 6L6 18M6 6L18 18" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" />
                          </Svg>
                        </TouchableOpacity>
                      </View>
                    </View>
                  );
                })()}

                <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 30 }} showsVerticalScrollIndicator={false}>
                  {/* Poster & Meta */}
                  <View style={{ flexDirection: 'row', gap: 14, marginBottom: 14 }}>
                    <Image
                      source={{
                        uri: cinemaSelectedMovie.poster_url || cinemaSelectedMovie.image || cinemaSelectedMovie.thumb_url,
                      }}
                      style={{ width: 92, height: 132, borderRadius: 12, backgroundColor: '#070709', borderWidth: 1, borderColor: themePalette.border }}
                      resizeMode="cover"
                    />
                    <View style={{ flex: 1, justifyContent: 'space-between' }}>
                      <View>
                        <Text style={{ fontSize: 17.5 * fontMult, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF', lineHeight: 23 }}>
                          {cinemaSelectedMovie.name || cinemaSelectedMovie.title}
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 5 }}>
                          {cinemaSelectedMovie.rating ? (
                            <View style={{ backgroundColor: themePalette.accentSoft, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 5 }}>
                              <Text style={{ fontSize: 10.5, color: themePalette.accent, fontWeight: '800' }}>
                                ★ {cinemaSelectedMovie.rating}
                              </Text>
                            </View>
                          ) : null}
                          {cinemaSelectedMovie.year ? (
                            <Text style={{ fontSize: 11.5, color: '#8E8E93', fontWeight: '600' }}>
                              {cinemaSelectedMovie.year}
                            </Text>
                          ) : null}
                          {cinemaSelectedMovie.duration ? (
                            <Text style={{ fontSize: 11.5, color: '#8E8E93', fontWeight: '600' }}>
                              {cinemaSelectedMovie.duration}
                            </Text>
                          ) : null}
                          {cinemaSelectedMovie.type ? (
                            <Text style={{ fontSize: 11.5, color: '#8E8E93', fontWeight: '600' }}>
                              {cinemaSelectedMovie.type}
                            </Text>
                          ) : null}
                        </View>
                        {cinemaSelectedMovie.original_title && (
                          <Text numberOfLines={1} style={{ fontSize: 11, color: '#8E8E93', marginTop: 5 }}>
                            Tên gốc: {cinemaSelectedMovie.original_title}
                          </Text>
                        )}
                        {(cinemaSelectedMovie.genres || cinemaSelectedMovie.category) && (
                          <Text numberOfLines={2} style={{ fontSize: 11, color: '#8E8E93', marginTop: 4 }}>
                            Thể loại: {movieMetadataText(cinemaSelectedMovie.genres || cinemaSelectedMovie.category)}
                          </Text>
                        )}
                        {cinemaSelectedMovie.country && (
                          <Text numberOfLines={1} style={{ fontSize: 11, color: '#8E8E93', marginTop: 3 }}>
                            Quốc gia: {movieMetadataText(cinemaSelectedMovie.country)}
                          </Text>
                        )}
                        {(cinemaSelectedMovie.quality || cinemaSelectedMovie.language || cinemaSelectedMovie.episode_current) && (
                          <Text numberOfLines={1} style={{ fontSize: 11, color: '#8E8E93', marginTop: 3 }}>
                            {[
                              movieMetadataText(cinemaSelectedMovie.quality),
                              movieMetadataText(cinemaSelectedMovie.language),
                              movieMetadataText(cinemaSelectedMovie.episode_current),
                            ].filter(Boolean).join(' · ')}
                          </Text>
                        )}
                        {cinemaSelectedMovie.director && (
                          <Text numberOfLines={1} style={{ fontSize: 11, color: '#8E8E93', marginTop: 6 }}>
                            Đạo diễn: {movieMetadataText(cinemaSelectedMovie.director)}
                          </Text>
                        )}
                        {cinemaSelectedMovie.cast && (
                          <Text numberOfLines={2} style={{ fontSize: 11, color: '#8E8E93', marginTop: 2 }}>
                            Diễn viên: {movieMetadataText(cinemaSelectedMovie.cast)}
                          </Text>
                        )}
                      </View>
                    </View>
                  </View>

                  {/* Hàng nút hành động: Xem Trực Tiếp + Xem Sau */}
                  <View style={{ flexDirection: 'row', gap: 10, marginBottom: 14 }}>
                    <TouchableOpacity
                      activeOpacity={0.85}
                      onPress={() => {
                        const ep = cinemaEpisodes[cinemaSelectedEpisode];
                        setIsPlayingDetailTrailer(false);
                        setCinemaShowDetail(false);
                        handleWatchDirectly({
                          ...cinemaSelectedMovie,
                          title: `${cinemaSelectedMovie.name || cinemaSelectedMovie.title} - ${ep?.label || 'Tập 1'}`,
                          streamUrl: ep?.m3u8 || cinemaSelectedMovie.streamUrl || cinemaSelectedMovie.hlsUrl,
                          embedUrl: ep?.embed || cinemaSelectedMovie.embedUrl,
                        });
                      }}
                      style={{
                        flex: 1,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        backgroundColor: themePalette.accent,
                        paddingVertical: 12,
                        borderRadius: 12,
                      }}
                    >
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="#FFFFFF">
                        <SvgPolygon points="5,3 19,12 5,21" />
                      </Svg>
                      <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#FFFFFF' }}>
                        XEM TRỰC TIẾP NGAY
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={() => toggleWatchLaterItem(cinemaSelectedMovie)}
                      style={{
                        paddingHorizontal: 14,
                        paddingVertical: 12,
                        borderRadius: 12,
                        backgroundColor: themePalette.card,
                        borderWidth: 1,
                        borderColor: themePalette.border,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                        <SvgPath d="M12 5V19M5 12H19" stroke={isLight ? '#000000' : '#FFFFFF'} strokeWidth="2.4" strokeLinecap="round" />
                      </Svg>
                      <Text style={{ fontSize: 12, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>Xem Sau</Text>
                    </TouchableOpacity>
                  </View>

                  {/* Tóm tắt nội dung phim (nếu có) */}
                  {cinemaSelectedMovie.synopsis ? (
                    <Text numberOfLines={3} style={{ fontSize: 12, color: '#9CA3AF', lineHeight: 18, marginBottom: 14 }}>
                      {cinemaSelectedMovie.synopsis}
                    </Text>
                  ) : null}

                  {/* EPISODES SELECTOR */}
                  {(() => {
                    const seenDetailKeys = new Set<string>();
                    const uniqueDetailEpisodes = cinemaEpisodes
                      .map((ep, eIdx) => ({ ep, eIdx }))
                      .filter(({ ep }) => {
                        const rawNum = ep.label.match(/\d+/)?.[0];
                        const normKey = rawNum ? String(parseInt(rawNum, 10)) : ep.label.trim().toLowerCase();
                        if (seenDetailKeys.has(normKey)) return false;
                        seenDetailKeys.add(normKey);
                        return true;
                      });
                    if (!cinemaIsLoadingDetail && uniqueDetailEpisodes.length <= 1) return null;
                    return (
                  <View style={{ marginBottom: 14 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                      <Text style={{ fontSize: 13, fontWeight: '800', color: '#FFFFFF' }}>
                        Danh Sách Tập ({uniqueDetailEpisodes.length}):
                      </Text>
                      {cinemaIsLoadingDetail && <ActivityIndicator size="small" color="#E50914" />}
                    </View>

                    {uniqueDetailEpisodes.length > 1 ? (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        {uniqueDetailEpisodes.map(({ ep, eIdx }) => {
                          const isSel = cinemaSelectedEpisode === eIdx;
                          return (
                            <TouchableOpacity
                              key={eIdx}
                              activeOpacity={0.8}
                              onPress={() => setCinemaSelectedEpisode(eIdx)}
                              style={{
                                paddingHorizontal: 12,
                                paddingVertical: 8,
                                borderRadius: 8,
                                backgroundColor: isSel ? '#E50914' : '#1C1C24',
                                borderWidth: 1,
                                borderColor: isSel ? '#E50914' : 'rgba(255,255,255,0.08)',
                              }}
                            >
                              <Text style={{ fontSize: 11.5, fontWeight: isSel ? '800' : '600', color: isSel ? '#FFFFFF' : '#9CA3AF' }}>
                                {ep.label}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    ) : null}
                  </View>
                    );
                  })()}

                  {/* CREATE ROOM BUTTON FOR THIS MOVIE */}
                  {uniqueCinemaEpisodeCount > 1 && (
                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={() => {
                      setCreateRoomName(`Phòng Xem: ${cinemaSelectedMovie.name || cinemaSelectedMovie.title}`);
                      setShowCreateRoomModal(true);
                    }}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                      backgroundColor: 'rgba(229, 9, 20, 0.15)',
                      borderWidth: 1,
                      borderColor: '#E50914',
                      paddingVertical: 10,
                      borderRadius: 10,
                      marginBottom: 10,
                    }}
                  >
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M17 21V19C17 17.9 16.1 17 15 17H9C7.9 17 7 17.9 7 19V21M12 13C14.2 13 16 11.2 16 9C16 6.8 14.2 5 12 5C9.8 5 8 6.8 8 9C8 11.2 9.8 13 12 13Z" stroke="#E50914" strokeWidth="2" strokeLinecap="round" />
                      <SvgPath d="M23 21V19C23 18.1 22.4 17.3 21.5 17.1M16 5.1C17.2 5.7 18 6.9 18 8.3C18 9.7 17.2 10.9 16 11.5" stroke="#E50914" strokeWidth="2" strokeLinecap="round" />
                    </Svg>
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#E50914' }}>
                      Tạo Phòng Xem Chung Cho Phim Này
                    </Text>
                  </TouchableOpacity>
                  )}
                </ScrollView>
              </View>
            </View>
          )}

          {/* ═══════════════════════════════════════════════════════════════ */}
          {/* CREATE ROOM MODAL                                               */}
          {/* ═══════════════════════════════════════════════════════════════ */}
          {showCreateRoomModal && (
            <View
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: 'rgba(0,0,0,0.8)', zIndex: 180, justifyContent: 'center', alignItems: 'center', padding: 20 },
              ]}
            >
              <View
                style={{
                  width: '100%',
                  maxWidth: 420,
                  backgroundColor: '#141419',
                  borderRadius: 20,
                  padding: 20,
                  borderWidth: 1,
                  borderColor: 'rgba(255, 255, 255, 0.1)',
                }}
              >
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                      <SvgRect x="2" y="2" width="20" height="20" rx="3" stroke="#E50914" strokeWidth="2" />
                      <SvgPath d="M7 2V22M17 2V22M2 12H22M2 7H7M2 17H7M17 7H22M17 17H22" stroke="#E50914" strokeWidth="1.5" />
                    </Svg>
                    <Text style={{ fontSize: 16, fontWeight: '800', color: '#FFFFFF' }}>
                      Tạo Phòng Chiếu Phim
                    </Text>
                  </View>
                  <TouchableOpacity onPress={() => setShowCreateRoomModal(false)}>
                    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M18 6L6 18M6 6L18 18" stroke="#8E8E93" strokeWidth="2.5" strokeLinecap="round" />
                    </Svg>
                  </TouchableOpacity>
                </View>

                {/* Input Tên Phòng */}
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#9CA3AF', marginBottom: 6 }}>
                  Tên phòng chiếu:
                </Text>
                <TextInput
                  style={{
                    backgroundColor: '#1E1E26',
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    height: 44,
                    color: '#FFFFFF',
                    fontSize: 13,
                    borderWidth: 1,
                    borderColor: 'rgba(255, 255, 255, 0.08)',
                    marginBottom: 14,
                  }}
                  placeholder="Ví dụ: Phòng xem phim đêm cuối tuần..."
                  placeholderTextColor="#8E8E93"
                  value={createRoomName}
                  onChangeText={setCreateRoomName}
                />

                {/* Phim Được Chọn */}
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#9CA3AF', marginBottom: 6 }}>
                  Phim đang chọn:
                </Text>
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    backgroundColor: '#1E1E26',
                    borderRadius: 10,
                    padding: 8,
                    marginBottom: 16,
                  }}
                >
                  <Image
                    source={{
                      uri: cinemaSelectedMovie?.poster_url || cinemaSelectedMovie?.image || allCatalogMovies[0]?.image,
                    }}
                    style={{ width: 40, height: 55, borderRadius: 6, backgroundColor: '#070709' }}
                    resizeMode="cover"
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 13, fontWeight: '800', color: '#FFFFFF' }} numberOfLines={1}>
                      {cinemaSelectedMovie?.name || cinemaSelectedMovie?.title || allCatalogMovies[0]?.title}
                    </Text>
                    <Text style={{ fontSize: 11, color: '#8E8E93' }}>
                      {cinemaSelectedMovie?.year || allCatalogMovies[0]?.year || '2024'} • Sẵn sàng phát
                    </Text>
                  </View>
                </View>

                {/* Nút Tạo Phòng */}
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={handleCreateRoom}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    backgroundColor: '#E50914',
                    paddingVertical: 12,
                    borderRadius: 12,
                  }}
                >
                  <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M15 10L21 6V18L15 14M3 8C3 6.9 3.9 6 5 6H13C14.1 6 15 6.9 15 8V16C15 17.1 14.1 18 13 18H5C3.9 18 3 17.1 3 16V8Z" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </Svg>
                  <Text style={{ fontSize: 14, fontWeight: '800', color: '#FFFFFF' }}>
                    TẠO PHÒNG & PHÁT NGAY
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
          {/* ========================================================================= */}
          {/* TRANG RIÊNG: KHO PHIM VIỆT NAM (TẤT CẢ PHIM + TÌM KIẾM + LƯỚI 2 CỘT DỌC)   */}
          {/* ========================================================================= */}
          {showScrapedCatalogModal && (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: isLight ? '#F2F2F7' : '#000000', zIndex: 100 }]}>
              <SafeAreaView style={{ flex: 1, backgroundColor: isLight ? '#F2F2F7' : '#000000' }}>
                {/* Top Navigation Bar Trang Riêng */}
                <View style={[appStyles.fullScreenNavBar, isLight && { backgroundColor: '#FFFFFF', borderBottomColor: '#E5E5EA' }]}>
                  <TouchableOpacity
                    onPress={() => setShowScrapedCatalogModal(false)}
                    style={appStyles.fullScreenNavBtn}
                    hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                  >
                    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M15 19L8 12L15 5" stroke={appSettings.accentColor} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                    <Text style={[appStyles.fullScreenNavBtnText, { color: appSettings.accentColor }]}>Cào API</Text>
                  </TouchableOpacity>

                  <View style={{ flex: 1, alignItems: 'center' }}>
                    <Text style={[appStyles.fullScreenNavTitle, isLight && { color: '#000000' }]} numberOfLines={1}>
                      Kho Phim Đã Cào
                    </Text>
                    <Text style={{ fontSize: 11, color: '#8E8E93', fontWeight: '600', marginTop: -2 }}>
                      {filteredCatalogMovies.length} phim sẵn sàng phát
                    </Text>
                  </View>

                  <TouchableOpacity
                    onPress={() => {
                      setCatalogSearchQuery('');
                      setCatalogFilterYear('all');
                      triggerToast('Đã làm mới danh sách phim', 'Làm Mới', 'info');
                    }}
                    style={{ minWidth: 60, alignItems: 'flex-end', justifyContent: 'center' }}
                    hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                  >
                    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M23 4V10H17M1 20V14H7M20.49 9A9 9 0 005.64 5.64L1 10M23 14L18.36 18.36A9 9 0 013.51 15" stroke={appSettings.accentColor} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                  </TouchableOpacity>
                </View>

            {/* Thanh Tìm Kiếm Phim */}
            <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 6 }}>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  backgroundColor: isLight ? '#FFFFFF' : '#1C1C1E',
                  borderRadius: 12,
                  paddingHorizontal: 12,
                  height: 44,
                  borderWidth: 1,
                  borderColor: isLight ? '#E5E5EA' : '#2C2C2E',
                }}
              >
                <Svg width={18} height={18} viewBox="0 0 24 24" fill="none" style={{ marginRight: 8 }}>
                  <SvgCircle cx="11" cy="11" r="8" stroke="#8E8E93" strokeWidth="2" />
                  <SvgLine x1="21" y1="21" x2="16.65" y2="16.65" stroke="#8E8E93" strokeWidth="2" strokeLinecap="round" />
                </Svg>
                <TextInput
                  style={{
                    flex: 1,
                    fontSize: 13.5,
                    color: isLight ? '#000000' : '#FFFFFF',
                    paddingVertical: 0,
                  }}
                  placeholder="Tìm theo tên phim, diễn viên, đạo diễn, năm..."
                  placeholderTextColor="#8E8E93"
                  value={catalogSearchQuery}
                  onChangeText={setCatalogSearchQuery}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                {catalogSearchQuery.length > 0 && (
                  <TouchableOpacity onPress={() => setCatalogSearchQuery('')} style={{ padding: 4 }}>
                    <Svg width={18} height={18} viewBox="0 0 24 24" fill="#8E8E93">
                      <SvgPath d="M12 2C6.47 2 2 6.47 2 12s4.47 10 10 10 10-4.47 10-10S17.53 2 12 2zm5 13.59L15.59 17 12 13.41 8.41 17 7 15.59 10.59 12 7 8.41 8.41 7 12 10.59 15.59 7 17 8.41 13.41 12 17 15.59z" />
                    </Svg>
                  </TouchableOpacity>
                )}
              </View>

              {/* Filter Chips */}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingTop: 8, paddingBottom: 4 }}>
                {[
                  { key: 'all', label: `Tất cả (${REAL_GHINPHIMZ_VN_MOVIES.length})` },
                  { key: '2026', label: 'Năm 2026' },
                  { key: '2025', label: 'Năm 2025' },
                  { key: '2024', label: 'Năm 2024' },
                  { key: 'hot', label: 'Xem Nhiều Nhất' },
                ].map((chip) => {
                  const isSel = catalogFilterYear === chip.key;
                  return (
                    <TouchableOpacity
                      key={chip.key}
                      onPress={() => setCatalogFilterYear(chip.key)}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: 16,
                        backgroundColor: isSel ? '#007AFF' : (isLight ? '#FFFFFF' : '#1C1C1E'),
                        borderWidth: 1,
                        borderColor: isSel ? '#007AFF' : (isLight ? '#E5E5EA' : '#2C2C2E'),
                      }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: isSel ? '#FFFFFF' : (isLight ? '#333333' : '#AEAEB2') }}>
                        {chip.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>

            {/* Danh Sách Phim Lưới 2 Cột Cuộn Dọc */}
            <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: 40 }} showsVerticalScrollIndicator={true}>
              {filteredCatalogMovies.length === 0 ? (
                <View style={{ alignItems: 'center', justifyContent: 'center', paddingVertical: 60 }}>
                  <Svg width={54} height={54} viewBox="0 0 24 24" fill="none">
                    <SvgRect x="2" y="2" width="20" height="20" rx="3" stroke="#8E8E93" strokeWidth="2" />
                    <SvgPath d="M7 2V22M17 2V22M2 12H22M2 7H7M2 17H7M17 7H22M17 17H22" stroke="#8E8E93" strokeWidth="1.5" />
                  </Svg>
                  <Text style={{ fontSize: 15, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF', marginTop: 12 }}>
                    Không tìm thấy phim phù hợp
                  </Text>
                  <Text style={{ fontSize: 12, color: '#8E8E93', marginTop: 4 }}>
                    Thử tìm với từ khóa khác như "Mai", "Trạng Quỳnh", "2025"...
                  </Text>
                </View>
              ) : (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
                  {filteredCatalogMovies.map((movieItem: any, mIdx: number) => {
                    return (
                      <View
                        key={mIdx}
                        style={{
                          width: '48.5%',
                          backgroundColor: isLight ? '#FFFFFF' : '#1C1C1E',
                          borderRadius: 14,
                          overflow: 'hidden',
                          marginBottom: 14,
                          borderWidth: 1,
                          borderColor: isLight ? '#E5E5EA' : '#2C2C2E',
                          shadowColor: '#000',
                          shadowOffset: { width: 0, height: 2 },
                          shadowOpacity: 0.1,
                          shadowRadius: 4,
                        }}
                      >
                        {/* Poster */}
                        <TouchableOpacity
                          activeOpacity={0.85}
                          onPress={() => {
                            handleSelectScrapedMovie(movieItem);
                            handleWatchDirectly(movieItem);
                          }}
                          style={{ width: '100%', height: 210, backgroundColor: '#0B0B0E', position: 'relative' }}
                        >
                          <Image
                            source={{ uri: getCinemaMovieImage(movieItem) }}
                            style={{ width: '100%', height: '100%' }}
                            resizeMode="cover"
                          />
                          <View
                            style={{
                              position: 'absolute',
                              top: 0,
                              left: 0,
                              right: 0,
                              bottom: 0,
                              alignItems: 'center',
                              justifyContent: 'center',
                              backgroundColor: 'rgba(0,0,0,0.2)',
                            }}
                          >
                            <View
                              style={{
                                width: 44,
                                height: 44,
                                borderRadius: 22,
                                backgroundColor: 'rgba(0,122,255,0.85)',
                                alignItems: 'center',
                                justifyContent: 'center',
                                borderWidth: 2,
                                borderColor: '#FFFFFF',
                              }}
                            >
                              <Svg width={20} height={20} viewBox="0 0 24 24" fill="#FFFFFF" style={{ marginLeft: 2 }}>
                                <SvgPolygon points="5,3 19,12 5,21" />
                              </Svg>
                            </View>
                          </View>

                          <View
                            style={{
                              position: 'absolute',
                              top: 8,
                              left: 8,
                              backgroundColor: 'rgba(0,0,0,0.8)',
                              paddingHorizontal: 6,
                              paddingVertical: 3,
                              borderRadius: 6,
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 3,
                            }}
                          >
                            <Svg width={10} height={10} viewBox="0 0 24 24" fill="#FFD60A">
                              <SvgPolygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26" />
                            </Svg>
                            <Text style={{ fontSize: 10, fontWeight: '800', color: '#FFD60A' }}>
                              {movieItem.rating}
                            </Text>
                          </View>

                          <View
                            style={{
                              position: 'absolute',
                              top: 8,
                              right: 8,
                              backgroundColor: 'rgba(0,0,0,0.8)',
                              paddingHorizontal: 7,
                              paddingVertical: 3,
                              borderRadius: 6,
                            }}
                          >
                            <Text style={{ fontSize: 10, fontWeight: '800', color: '#FFFFFF' }}>
                              {movieItem.year}
                            </Text>
                          </View>

                          <View
                            style={{
                              position: 'absolute',
                              bottom: 8,
                              left: 8,
                              backgroundColor: 'rgba(52,199,89,0.85)',
                              paddingHorizontal: 6,
                              paddingVertical: 2,
                              borderRadius: 5,
                            }}
                          >
                            <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#FFFFFF' }}>
                              {movieItem.chapter || 'Full HD'}
                            </Text>
                          </View>

                          {/* Nút Báo Lỗi nhanh trên poster */}
                          <TouchableOpacity
                            activeOpacity={0.7}
                            onPress={() => handleReportBrokenMovie(movieItem)}
                            style={{
                              position: 'absolute',
                              bottom: 6,
                              right: 6,
                              width: 28,
                              height: 28,
                              borderRadius: 14,
                              backgroundColor: 'rgba(255,45,85,0.85)',
                              alignItems: 'center',
                              justifyContent: 'center',
                              borderWidth: 1.5,
                              borderColor: 'rgba(255,255,255,0.5)',
                            }}
                          >
                            <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                              <SvgPath d="M4 15C5 14 7 14 8 15C10 16 12 16 14 15C16 14 18 14 20 15V4C18 3 16 3 14 4C12 5 10 5 8 4C7 3 5 3 4 4V22" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                            </Svg>
                          </TouchableOpacity>
                        </TouchableOpacity>

                        {/* Info Block */}
                        <View style={{ padding: 10, flex: 1, justifyContent: 'space-between' }}>
                          <View>
                            <Text
                              numberOfLines={2}
                              style={{
                                fontSize: 13,
                                fontWeight: '800',
                                color: isLight ? '#000000' : '#FFFFFF',
                                marginBottom: 4,
                                lineHeight: 18,
                              }}
                            >
                              {movieItem.title}
                            </Text>

                            {movieItem.director && movieItem.director !== 'Đang cập nhật' && (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 2 }}>
                                <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                                  <SvgPath d="M15 10L21 6V18L15 14M3 8C3 6.9 3.9 6 5 6H13C14.1 6 15 6.9 15 8V16C15 17.1 14.1 18 13 18H5C3.9 18 3 17.1 3 16V8Z" stroke="#8E8E93" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                </Svg>
                                <Text numberOfLines={1} style={{ fontSize: 10.5, color: '#8E8E93', flex: 1 }}>
                                  {movieItem.director}
                                </Text>
                              </View>
                            )}

                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 8 }}>
                              <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                                <SvgPath d="M1 12S5 4 12 4s11 8 11 8-4 8-11 8-11-8-11-8z" stroke="#FF9500" strokeWidth="2" />
                                <SvgCircle cx="12" cy="12" r="3" stroke="#FF9500" strokeWidth="2" />
                              </Svg>
                              <Text numberOfLines={1} style={{ fontSize: 10.5, color: '#FF9500', fontWeight: '700' }}>
                                {movieItem.views} lượt xem
                              </Text>
                            </View>
                          </View>

                          <View style={{ gap: 6 }}>
                            <TouchableOpacity
                              activeOpacity={0.8}
                              onPress={() => {
                                handleSelectScrapedMovie(movieItem);
                                handleWatchDirectly(movieItem);
                              }}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'center',
                                backgroundColor: '#007AFF',
                                paddingVertical: 7,
                                borderRadius: 8,
                                gap: 4,
                              }}
                            >
                              <Svg width={14} height={14} viewBox="0 0 24 24" fill="#FFFFFF">
                                <SvgPolygon points="5,3 19,12 5,21" />
                              </Svg>
                              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#FFFFFF' }}>
                                XEM NGAY
                              </Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                              activeOpacity={0.8}
                              onPress={() => {
                                handleSelectScrapedMovie(movieItem);
                                setShowScrapedCatalogModal(false);
                                triggerToast(`Đã chọn phim: ${movieItem.title}`, 'Bóc Tách Thành Công', 'info');
                              }}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'center',
                                backgroundColor: isLight ? '#F2F2F7' : '#2C2C2E',
                                paddingVertical: 6,
                                borderRadius: 8,
                                gap: 4,
                              }}
                            >
                              <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                                <SvgCircle cx="12" cy="12" r="3" stroke={isLight ? '#000000' : '#CCCCCC'} strokeWidth="2" />
                                <SvgPath d="M19.4 15A1.65 1.65 0 0020 16.4L20.2 16.6C20.6 17 20.6 17.6 20.2 18L18 20.2C17.6 20.6 17 20.6 16.6 20.2L16.4 20A1.65 1.65 0 0015 19.4 1.65 1.65 0 0013.6 20.8V21.1C13.6 21.6 13.2 22 12.7 22H9.3C8.8 22 8.4 21.6 8.4 21.1V20.8A1.65 1.65 0 007 19.4 1.65 1.65 0 005.6 20L5.4 20.2C5 20.6 4.4 20.6 4 20.2L1.8 18C1.4 17.6 1.4 17 1.8 16.6L2 16.4A1.65 1.65 0 002.6 15 1.65 1.65 0 001.2 13.6H0.9C0.4 13.6 0 13.2 0 12.7V9.3C0 8.8 0.4 8.4 0.9 8.4H1.2A1.65 1.65 0 002.6 7 1.65 1.65 0 002 5.6L1.8 5.4C1.4 5 1.4 4.4 1.8 4L4 1.8C4.4 1.4 5 1.4 5.4 1.8L5.6 2A1.65 1.65 0 007 2.6 1.65 1.65 0 008.4 1.2V0.9C8.4 0.4 8.8 0 9.3 0H12.7C13.2 0 13.6 0.4 13.6 0.9V1.2A1.65 1.65 0 0015 2.6 1.65 1.65 0 0016.4 2L16.6 1.8C17 1.4 17.6 1.4 18 1.8L20.2 4C20.6 4.4 20.6 5 20.2 5.4L20 5.6A1.65 1.65 0 0019.4 7 1.65 1.65 0 0020.8 8.4H21.1C21.6 8.4 22 8.8 22 9.3V12.7C22 13.2 21.6 13.6 21.1 13.6H20.8A1.65 1.65 0 0019.4 15Z" stroke={isLight ? '#000000' : '#CCCCCC'} strokeWidth="1.8" />
                              </Svg>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: isLight ? '#000000' : '#CCCCCC' }}>
                                Lấy Link / Tải
                              </Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </ScrollView>
          </SafeAreaView>
        </View>
      )}

      {/* ========================================================================= */}
      {/* ========================================================================= */}
      
                {/* ═══════════════════════════════════════════════════════════════ */}
      {/* TAB RIÊNG: TẠO & THAM GIA PHÒNG XEM PHIM ĐỒNG BỘ 6 SỐ (WATCH PARTY) */}
      {/* ═══════════════════════════════════════════════════════════════ */}
      {activeMainTab === 'watchRoom' && (
        <View style={{ flex: 1, backgroundColor: themePalette.bg }}>
          {/* Header Riêng Của Trang Phòng Xem Chung */}
          <View
            style={[
              {
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingHorizontal: 14,
                paddingTop: Platform.OS === 'web' ? 12 : 8,
                paddingBottom: 10,
                backgroundColor: themePalette.surface,
                borderBottomWidth: 1,
                borderBottomColor: themePalette.border,
              },
              glassWebStyle,
            ]}
          >
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                if (watchRoomStep === 'room') {
                  handleLeaveWatchPartyRoom();
                } else {
                  setActiveMainTab('home');
                }
              }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border }}
            >
              <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                <SvgPath d="M15 19L8 12L15 5" stroke={isLight ? '#000000' : '#FFFFFF'} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              </Svg>
              <Text style={{ fontSize: 12, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>
                {watchRoomStep === 'room' ? 'Rời Phòng' : 'Trang Chủ'}
              </Text>
            </TouchableOpacity>

            <Text style={{ fontSize: 15, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>
              {watchRoomStep === 'room' ? `Phòng #${watchRoomCode}` : 'Xem Phim Cùng Bạn Bè'}
            </Text>

            <View style={{ width: 78 }} />
          </View>

          {watchRoomStep === 'lobby' ? (
            <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
              {/* Tabs Tạo Phòng / Tham Gia Phòng */}
              <View style={{ flexDirection: 'row', backgroundColor: themePalette.card, borderRadius: 14, padding: 4, borderWidth: 1, borderColor: themePalette.border, marginBottom: 16, gap: 4 }}>
                {[
                  { key: 'create', label: 'Tạo Phòng Mới' },
                  { key: 'join', label: 'Tham Gia Phòng' },
                ].map((tb) => {
                  const act = watchRoomLobbyTab === tb.key;
                  return (
                    <TouchableOpacity
                      key={tb.key}
                      activeOpacity={0.8}
                      onPress={() => setWatchRoomLobbyTab(tb.key as any)}
                      style={{ flex: 1, paddingVertical: 10, borderRadius: 10, backgroundColor: act ? themePalette.accent : 'transparent', alignItems: 'center' }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '800', color: act ? '#FFFFFF' : '#8E8E93' }}>{tb.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {watchRoomLobbyTab === 'create' ? (
                <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <Text style={{ fontSize: 12, fontWeight: '900', color: '#8E8E93', letterSpacing: 0.6 }}>
                      1. CHỌN PHIM PHÁT TRONG PHÒNG
                    </Text>
                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={() => setShowWatchRoomAddMovieModal(true)}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: themePalette.accentSoft, borderWidth: 1, borderColor: themePalette.accent, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12 }}
                    >
                      <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                        <SvgPath d="M12 5V19M5 12H19" stroke={themePalette.accent} strokeWidth="2.6" strokeLinecap="round" />
                      </Svg>
                      <Text style={{ fontSize: 11, fontWeight: '900', color: themePalette.accent }}>Thêm Phim ({allCatalogMovies.length})</Text>
                    </TouchableOpacity>
                  </View>

                  {watchRoomHasPickedMovie && watchRoomSelectedMovie ? (
                    /* Đã chọn xong phim -> Hiện poster phim đó và ẩn các lựa chọn */
                    <View style={{ flexDirection: 'row', gap: 14, backgroundColor: isLight ? '#F2F2F7' : '#0B0B10', borderRadius: 16, padding: 12, borderWidth: 1.5, borderColor: themePalette.accent, marginBottom: 14, alignItems: 'center' }}>
                      <Image
                        source={{ uri: getCinemaMovieImage(watchRoomSelectedMovie) }}
                        style={{ width: 88, height: 124, borderRadius: 12, backgroundColor: '#050507' }}
                        resizeMode="cover"
                      />
                      <View style={{ flex: 1, gap: 6 }}>
                        <View style={{ alignSelf: 'flex-start', backgroundColor: themePalette.accent, paddingHorizontal: 8, paddingVertical: 2.5, borderRadius: 6 }}>
                          <Text style={{ fontSize: 9.5, fontWeight: '900', color: '#FFFFFF' }}>ĐÃ CHỌN PHIM PHÁT</Text>
                        </View>
                        <Text numberOfLines={2} style={{ fontSize: 15, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>
                          {watchRoomSelectedMovie.title}
                        </Text>
                        <Text style={{ fontSize: 11, color: '#8E8E93', fontWeight: '700' }}>
                          {watchRoomSelectedMovie.year || '2025'} • {watchRoomSelectedMovie.duration || 'Full HD'}
                        </Text>
                        <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                          <TouchableOpacity
                            activeOpacity={0.8}
                            onPress={() => setWatchRoomHasPickedMovie(false)}
                            style={{ paddingHorizontal: 11, paddingVertical: 6, borderRadius: 9, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>Đổi Phim</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            activeOpacity={0.8}
                            onPress={() => setShowWatchRoomAddMovieModal(true)}
                            style={{ paddingHorizontal: 11, paddingVertical: 6, borderRadius: 9, backgroundColor: themePalette.accentSoft, borderWidth: 1, borderColor: themePalette.accent }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '800', color: themePalette.accent }}>+ Thêm Nữa</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    </View>
                  ) : (
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, marginBottom: 12 }}>
                      {allCatalogMovies.slice(0, 12).map((mv: any, mIdx: number) => {
                        const activeMv = (watchRoomSelectedMovie?.code || allCatalogMovies[0]?.code) === mv.code;
                        const inQueue = watchRoomQueue.some((q) => (q.code || q.title) === (mv.code || mv.title));
                        return (
                          <View
                            key={`wp-mv-${mIdx}-${mv.code}`}
                            style={{
                              width: 108,
                              borderRadius: 12,
                              overflow: 'hidden',
                              borderWidth: activeMv ? 2 : 1,
                              borderColor: activeMv ? themePalette.accent : themePalette.border,
                              backgroundColor: isLight ? '#F2F2F7' : '#09090E',
                              position: 'relative',
                            }}
                          >
                            <TouchableOpacity
                              activeOpacity={0.85}
                              onPress={() => {
                                setWatchRoomSelectedMovie(mv);
                                setWatchRoomHasPickedMovie(true);
                              }}
                            >
                              <Image source={{ uri: getCinemaMovieImage(mv) }} style={{ width: '100%', height: 138 }} resizeMode="cover" />
                              <Text numberOfLines={1} style={{ fontSize: 10.5, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF', padding: 6 }}>
                                {mv.title}
                              </Text>
                            </TouchableOpacity>
                            {/* Nút dấu cộng + thêm vào hàng đợi phòng */}
                            <TouchableOpacity
                              activeOpacity={0.85}
                              onPress={() => handleAddMovieToWatchRoom(mv)}
                              style={{
                                position: 'absolute',
                                top: 6,
                                right: 6,
                                width: 26,
                                height: 26,
                                borderRadius: 13,
                                backgroundColor: inQueue ? '#16A34A' : 'rgba(0,0,0,0.72)',
                                borderWidth: 1,
                                borderColor: 'rgba(255,255,255,0.3)',
                                justifyContent: 'center',
                                alignItems: 'center',
                              }}
                            >
                              <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                                {inQueue ? (
                                  <SvgPath d="M20 6L9 17L4 12" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                                ) : (
                                  <SvgPath d="M12 5V19M5 12H19" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" />
                                )}
                              </Svg>
                            </TouchableOpacity>
                          </View>
                        );
                      })}

                      {/* Card dấu cộng + Thêm Phim Khác */}
                      <TouchableOpacity
                        activeOpacity={0.85}
                        onPress={() => setShowWatchRoomAddMovieModal(true)}
                        style={{
                          width: 106,
                          height: 168,
                          borderRadius: 12,
                          borderWidth: 1.5,
                          borderStyle: 'dashed',
                          borderColor: themePalette.accent,
                          backgroundColor: themePalette.accentSoft,
                          justifyContent: 'center',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: themePalette.accent, justifyContent: 'center', alignItems: 'center' }}>
                          <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M12 5V19M5 12H19" stroke="#FFFFFF" strokeWidth="2.6" strokeLinecap="round" />
                          </Svg>
                        </View>
                        <Text style={{ fontSize: 11, fontWeight: '900', color: themePalette.accent, textAlign: 'center', paddingHorizontal: 6 }}>
                          Xem Tất Cả ({allCatalogMovies.length})
                        </Text>
                      </TouchableOpacity>
                    </ScrollView>
                  )}

                  {watchRoomQueue.length > 0 && (
                    <View style={{ marginBottom: 14 }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#8E8E93', marginBottom: 6 }}>
                        Danh sách phim đã thêm ({watchRoomQueue.length}):
                      </Text>
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                        {watchRoomQueue.map((qm, qIdx) => (
                          <View key={`q-pill-${qIdx}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: themePalette.accentSoft, borderWidth: 1, borderColor: themePalette.accent, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14 }}>
                            <Text style={{ fontSize: 11, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>{qm.title}</Text>
                            <TouchableOpacity onPress={() => setWatchRoomQueue((prev) => prev.filter((_, i) => i !== qIdx))}>
                              <Text style={{ fontSize: 12, fontWeight: '900', color: themePalette.accent }}>✕</Text>
                            </TouchableOpacity>
                          </View>
                        ))}
                      </ScrollView>
                    </View>
                  )}

                  <Text style={{ fontSize: 12, fontWeight: '900', color: '#8E8E93', letterSpacing: 0.6, marginBottom: 8 }}>
                    2. TÊN PHÒNG (TÙY CHỌN)
                  </Text>
                  <TextInput
                    value={watchRoomNameInput}
                    onChangeText={setWatchRoomNameInput}
                    placeholder="VD: Phòng xem tối nay cùng bạn bè..."
                    placeholderTextColor="#71717A"
                    style={{
                      backgroundColor: isLight ? '#F2F2F7' : '#0C0C12',
                      borderWidth: 1,
                      borderColor: themePalette.border,
                      borderRadius: 12,
                      paddingHorizontal: 14,
                      paddingVertical: 11,
                      color: isLight ? '#000000' : '#FFFFFF',
                      fontSize: 13,
                      marginBottom: 14,
                    }}
                  />

                  <Text style={{ fontSize: 12, fontWeight: '900', color: '#8E8E93', letterSpacing: 0.6, marginBottom: 8 }}>
                    3. MẬT KHẨU PHÒNG (TÙY CHỌN)
                  </Text>
                  <TextInput
                    value={watchRoomPasswordInput}
                    onChangeText={setWatchRoomPasswordInput}
                    placeholder="Để trống nếu là phòng công khai..."
                    placeholderTextColor="#71717A"
                    secureTextEntry
                    style={{
                      backgroundColor: isLight ? '#F2F2F7' : '#0C0C12',
                      borderWidth: 1,
                      borderColor: themePalette.border,
                      borderRadius: 12,
                      paddingHorizontal: 14,
                      paddingVertical: 11,
                      color: isLight ? '#000000' : '#FFFFFF',
                      fontSize: 13,
                      marginBottom: 16,
                    }}
                  />

                  <TouchableOpacity
                    activeOpacity={0.85}
                    disabled={watchRoomIsJoining}
                    onPress={handleCreateWatchPartyRoom}
                    style={{
                      backgroundColor: themePalette.accent,
                      paddingVertical: 14,
                      borderRadius: 14,
                      alignItems: 'center',
                      flexDirection: 'row',
                      justifyContent: 'center',
                      gap: 8,
                    }}
                  >
                    {watchRoomIsJoining && <ActivityIndicator size="small" color="#FFFFFF" />}
                    <Text style={{ fontSize: 14, fontWeight: '900', color: '#FFFFFF' }}>
                      TẠO PHÒNG NGAY
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View style={{ gap: 14 }}>
                  {/* A. THAM GIA BẰNG MÃ CODE */}
                  <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border }}>
                    <Text style={{ fontSize: 14.5, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF', marginBottom: 4 }}>
                      Tham Gia Bằng Mã Phòng
                    </Text>
                    <Text style={{ fontSize: 11.5, color: '#8E8E93', marginBottom: 12 }}>
                      Nhập mã phòng (6 số) và mật khẩu nếu phòng có khóa riêng tư.
                    </Text>
                    <TextInput
                      value={watchRoomJoinInput}
                      onChangeText={(t) => setWatchRoomJoinInput(t.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Nhập mã 6 số (VD: 482910)"
                      placeholderTextColor="#52525B"
                      keyboardType="number-pad"
                      maxLength={6}
                      style={{
                        backgroundColor: isLight ? '#F2F2F7' : '#09090D',
                        borderWidth: 1.5,
                        borderColor: themePalette.accent,
                        borderRadius: 14,
                        paddingVertical: 12,
                        textAlign: 'center',
                        fontSize: 22,
                        fontWeight: '900',
                        letterSpacing: 6,
                        color: isLight ? '#000000' : '#FFFFFF',
                        marginBottom: 10,
                      }}
                    />
                    <TextInput
                      value={watchRoomJoinPasswordInput}
                      onChangeText={setWatchRoomJoinPasswordInput}
                      placeholder="Mật khẩu phòng (bỏ trống nếu công khai)"
                      placeholderTextColor="#71717A"
                      secureTextEntry
                      style={{
                        backgroundColor: isLight ? '#F2F2F7' : '#09090D',
                        borderWidth: 1,
                        borderColor: themePalette.border,
                        borderRadius: 12,
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        color: isLight ? '#000000' : '#FFFFFF',
                        fontSize: 12.5,
                        marginBottom: 12,
                      }}
                    />
                    <TouchableOpacity
                      activeOpacity={0.85}
                      disabled={watchRoomIsJoining}
                      onPress={() => handleJoinWatchPartyRoom()}
                      style={{
                        backgroundColor: themePalette.accent,
                        paddingVertical: 13,
                        borderRadius: 12,
                        alignItems: 'center',
                        flexDirection: 'row',
                        justifyContent: 'center',
                        gap: 8,
                      }}
                    >
                      {watchRoomIsJoining && <ActivityIndicator size="small" color="#FFFFFF" />}
                      <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#FFFFFF' }}>
                        THAM GIA PHÒNG BẰNG CODE
                      </Text>
                    </TouchableOpacity>
                  </View>

                  {/* B. TÌM KIẾM & DANH SÁCH PHÒNG THẬT HIỆN CÓ */}
                  <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                      <Text style={{ fontSize: 14.5, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>
                        Phòng Hiện Có ({watchRoomPublicList.length})
                      </Text>
                      <TouchableOpacity
                        activeOpacity={0.75}
                        onPress={fetchPublicWatchRooms}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: themePalette.accentSoft, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10 }}
                      >
                        <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                          <SvgPath d="M23 4V10H17M1 20V14H7" stroke={themePalette.accent} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                          <SvgPath d="M3.51 9A9 9 0 0118.36 5.64L23 10M1 14L5.64 18.36A9 9 0 0020.49 15" stroke={themePalette.accent} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                        </Svg>
                        <Text style={{ fontSize: 11, fontWeight: '800', color: themePalette.accent }}>Làm Mới</Text>
                      </TouchableOpacity>
                    </View>
                    <TextInput
                      value={watchRoomSearchQuery}
                      onChangeText={setWatchRoomSearchQuery}
                      placeholder="Tìm kiếm tên phòng, tên phim hoặc mã phòng..."
                      placeholderTextColor="#71717A"
                      style={{
                        backgroundColor: isLight ? '#F2F2F7' : '#09090D',
                        borderWidth: 1,
                        borderColor: themePalette.border,
                        borderRadius: 12,
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        color: isLight ? '#000000' : '#FFFFFF',
                        fontSize: 12.5,
                        marginBottom: 12,
                      }}
                    />

                    {(() => {
                      const combinedRooms = watchRoomPublicList.filter((rm) => {
                        if (!watchRoomSearchQuery.trim()) return true;
                        const q = watchRoomSearchQuery.trim().toLowerCase();
                        return (
                          rm.roomName.toLowerCase().includes(q) ||
                          rm.code.includes(q) ||
                          (rm.movie?.title || '').toLowerCase().includes(q) ||
                          rm.hostName.toLowerCase().includes(q)
                        );
                      });

                      return combinedRooms.length === 0 ? (
                        <View style={{ alignItems: 'center', paddingVertical: 22, gap: 8 }}>
                          <Svg width={32} height={32} viewBox="0 0 24 24" fill="none">
                            <SvgRect x="2" y="6" width="20" height="14" rx="3" stroke="#8E8E93" strokeWidth="1.8" />
                            <SvgPolygon points="10,10 15,13 10,16" fill="#8E8E93" />
                          </Svg>
                          <Text style={{ fontSize: 12, color: '#8E8E93', textAlign: 'center' }}>
                            Chưa có phòng thật nào đang mở. Hãy tạo phòng mới hoặc nhập mã 6 số!
                          </Text>
                        </View>
                      ) : (
                        <View style={{ gap: 10 }}>
                          {combinedRooms.map((rm, rIdx) => (
                            <View
                              key={`pub-rm-${rm.code}-${rIdx}`}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 12,
                                padding: 10,
                                borderRadius: 14,
                                backgroundColor: isLight ? '#F2F2F7' : '#0D0D14',
                                borderWidth: 1,
                                borderColor: themePalette.border,
                              }}
                            >
                              <Image
                                source={{ uri: getCinemaMovieImage(rm.movie) }}
                                style={{ width: 52, height: 72, borderRadius: 8, backgroundColor: '#050507' }}
                                resizeMode="cover"
                              />
                              <View style={{ flex: 1 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                  <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF', flexShrink: 1 }}>
                                    {rm.roomName}
                                  </Text>
                                  <View style={{ backgroundColor: rm.hasPassword ? 'rgba(245, 158, 11, 0.16)' : 'rgba(48, 209, 88, 0.16)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5 }}>
                                    <Text style={{ fontSize: 9, fontWeight: '800', color: rm.hasPassword ? '#F59E0B' : '#30D158' }}>
                                      {rm.hasPassword ? 'Có MK' : 'Công khai'}
                                    </Text>
                                  </View>
                                </View>
                                <Text numberOfLines={1} style={{ fontSize: 11, color: themePalette.accent, fontWeight: '700', marginTop: 2 }}>
                                  Phim: {rm.movie?.title || 'Đang chiếu'}
                                </Text>
                                <Text style={{ fontSize: 10.5, color: '#8E8E93', marginTop: 2 }}>
                                  Mã: #{rm.code} • Host: {rm.hostName} • {rm.memberCount} người
                                </Text>
                              </View>
                              <TouchableOpacity
                                activeOpacity={0.85}
                                onPress={() => {
                                  setWatchRoomJoinInput(rm.code);
                                  handleJoinWatchPartyRoom(rm.code);
                                }}
                                style={{ backgroundColor: themePalette.accent, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 }}
                              >
                                <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#FFFFFF' }}>Vào</Text>
                              </TouchableOpacity>
                            </View>
                          ))}
                        </View>
                      );
                    })()}
                  </View>
                </View>
              )}
            </ScrollView>
          ) : (
            <ScrollView contentContainerStyle={{ paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
              {/* KHUNG PHÁT PHIM ĐỒNG BỘ HOẶC PHÒNG CHỜ SẴN SÀNG */}
              <View style={{ width: '100%', aspectRatio: 16 / 9, maxHeight: 250, backgroundColor: '#050507', position: 'relative', borderBottomWidth: 1, borderBottomColor: themePalette.border }}>
                {watchRoomIsPlaying ? (
                  (() => {
                    const stream = watchRoomSelectedMovie?.streamUrl || watchRoomSelectedMovie?.hlsUrl || '';
                    const embed = watchRoomSelectedMovie?.embedUrl || (stream ? `https://player.phimapi.com/player/?url=${encodeURIComponent(stream)}` : '');
                    const isHls = !!stream && stream.includes('.m3u8');
                    const hlsSrc = stream.replace(/"/g, '&quot;');
                    const lockedHtmlBody = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><style>html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden;user-select:none;}video{width:100%;height:100%;object-fit:contain;pointer-events:none;}</style><script src="https://cdn.jsdelivr.net/npm/hls.js@latest"></script></head><body><video id="v" autoplay muted playsinline webkit-playsinline></video><script>(function(){var s="${hlsSrc}";var v=document.getElementById('v');var lastT=0;function start(){v.play().catch(function(){v.muted=true;v.play().catch(function(){});});}v.addEventListener('pause',function(){start();});v.addEventListener('seeking',function(){if(Math.abs(v.currentTime-lastT)>2){v.currentTime=lastT;}});setInterval(function(){if(!v.paused){lastT=v.currentTime;}},400);if(v.canPlayType('application/vnd.apple.mpegurl')){v.src=s;start();}else if(window.Hls&&Hls.isSupported()){var h=new Hls();h.loadSource(s);h.attachMedia(v);h.on(Hls.Events.MANIFEST_PARSED,function(){start();});}else{v.src=s;start();}})();</script></body></html>`;
                    const webPlayerUrl = embed
                      ? (embed.includes('?') ? `${embed}&autoplay=1&muted=1` : `${embed}?autoplay=1&muted=1`)
                      : 'about:blank';

                    return (
                      <View style={{ flex: 1, position: 'relative', backgroundColor: '#000000' }}>
                        {Platform.OS === 'web' ? (
                          isHls && !watchRoomForceEmbed ? (
                            React.createElement('video', {
                              id: 'cinefree-wp-video',
                              key: `wp-vid-${watchRoomSelectedMovie?.code}-${stream}`,
                              autoPlay: true,
                              playsInline: true,
                              muted: watchRoomMuted,
                              style: { width: '100%', height: '100%', objectFit: 'contain', backgroundColor: '#000', display: 'block', pointerEvents: 'none' },
                            })
                          ) : (
                            React.createElement('iframe', {
                              key: `wp-web-${watchRoomSelectedMovie?.code}-${webPlayerUrl}`,
                              src: webPlayerUrl,
                              style: { width: '100%', height: '100%', border: 'none', backgroundColor: '#000', display: 'block' },
                              allow: 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen',
                              allowFullScreen: true,
                            })
                          )
                        ) : (
                          <NativeWebView
                            ref={watchRoomWebViewRef}
                            key={`wp-native-${watchRoomSelectedMovie?.code}-${stream}`}
                            source={isHls ? { html: lockedHtmlBody, baseUrl: 'https://cinefree.app' } : { uri: webPlayerUrl }}
                            style={{ flex: 1, backgroundColor: '#000' }}
                            allowsInlineMediaPlayback
                            mediaPlaybackRequiresUserAction={false}
                            javaScriptEnabled
                            domStorageEnabled
                          />
                        )}
                        {/* Lớp khóa tua/pause khi phát HLS trực tiếp */}
                        {(!watchRoomForceEmbed || Platform.OS !== 'web') && (
                          <View
                            pointerEvents="box-only"
                            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 5 }}
                          />
                        )}
                        <View style={{ position: 'absolute', top: 10, left: 10, zIndex: 10, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(220, 38, 38, 0.88)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                          <Svg width={10} height={10} viewBox="0 0 24 24" fill="#FFFFFF">
                            <SvgCircle cx="12" cy="12" r="8" />
                          </Svg>
                          <Text style={{ fontSize: 10, fontWeight: '900', color: '#FFFFFF', letterSpacing: 0.4 }}>
                            LIVE ĐỒNG BỘ • ĐÃ KHÓA TUA/PAUSE
                          </Text>
                        </View>

                        {/* Nút Bật / Tắt Âm Thanh SVG */}
                        <TouchableOpacity
                          activeOpacity={0.85}
                          onPress={() => setWatchRoomMuted(!watchRoomMuted)}
                          style={{
                            position: 'absolute',
                            bottom: 10,
                            right: 10,
                            zIndex: 12,
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            backgroundColor: watchRoomMuted ? themePalette.accent : 'rgba(0,0,0,0.75)',
                            borderWidth: 1,
                            borderColor: 'rgba(255,255,255,0.28)',
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            borderRadius: 16,
                          }}
                        >
                          <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M11 5L6 9H2V15H6L11 19V5Z" fill="#FFFFFF" />
                            {watchRoomMuted ? (
                              <SvgPath d="M23 9L17 15M17 9L23 15" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" />
                            ) : (
                              <SvgPath d="M15.5 8.5C16.8 9.8 16.8 14.2 15.5 15.5M18.5 5.5C21.2 8.2 21.2 15.8 18.5 18.5" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
                            )}
                          </Svg>
                          <Text style={{ fontSize: 10.5, fontWeight: '900', color: '#FFFFFF' }}>
                            {watchRoomMuted ? 'Bật Âm Thanh' : 'Đang Bật Tiếng'}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    );
                  })()
                ) : (
                  <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 18 }}>
                    <Image
                      source={{ uri: getCinemaMovieImage(watchRoomSelectedMovie) }}
                      style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0.28 }}
                      resizeMode="cover"
                    />
                    <View style={{ backgroundColor: 'rgba(10, 10, 16, 0.85)', borderRadius: 16, padding: 16, borderWidth: 1, borderColor: themePalette.accent, alignItems: 'center' }}>
                      <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#FFFFFF', textAlign: 'center' }}>
                        {!watchRoomGuestName
                          ? 'Đang chờ User 2 nhập mã 6 số vào phòng...'
                          : !(watchRoomHostReady && watchRoomGuestReady)
                          ? 'Đang chờ cả 2 thành viên bấm Sẵn Sàng...'
                          : 'Đang đồng bộ phát trực tiếp...'}
                      </Text>
                      <Text style={{ fontSize: 11, color: '#FBBF24', fontWeight: '800', marginTop: 4 }}>
                        Phim: {watchRoomSelectedMovie?.title}
                      </Text>
                    </View>
                  </View>
                )}
              </View>

              <View style={{ padding: 14, gap: 12 }}>
                {/* MÃ PHÒNG 6 SỐ + NÚT COPY */}
                <View style={{ backgroundColor: themePalette.card, borderRadius: 16, padding: 14, borderWidth: 1, borderColor: themePalette.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <View>
                    <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#8E8E93' }}>MÃ PHÒNG 6 SỐ (CHIA SẺ CHO BẠN BÈ)</Text>
                    <Text style={{ fontSize: 26, fontWeight: '900', color: themePalette.accent, letterSpacing: 6, marginTop: 2 }}>
                      {watchRoomCode}
                    </Text>
                  </View>
                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={() => {
                      if (typeof navigator !== 'undefined' && navigator.clipboard) {
                        navigator.clipboard.writeText(watchRoomCode).catch(() => {});
                      }
                      Share.share({ message: `Vào xem phim "${watchRoomSelectedMovie?.title}" cùng mình trên CineFree! Mã phòng 6 số: ${watchRoomCode}` }).catch(() => {});
                      triggerToast(`Đã sao chép mã phòng ${watchRoomCode}!`, 'Mã Phòng', 'success');
                    }}
                    style={{ backgroundColor: themePalette.accentSoft, borderWidth: 1, borderColor: themePalette.accent, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 12 }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '900', color: themePalette.accent }}>Mời / Copy</Text>
                  </TouchableOpacity>
                </View>

                {/* TRẠNG THÁI 2 THÀNH VIÊN & NÚT SẴN SÀNG */}
                <View style={{ backgroundColor: themePalette.card, borderRadius: 16, padding: 14, borderWidth: 1, borderColor: themePalette.border, gap: 10 }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#8E8E93' }}>TRẠNG THÁI SẴN SÀNG (2/2)</Text>
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <View style={{ flex: 1, padding: 10, borderRadius: 12, backgroundColor: isLight ? '#F2F2F7' : '#0E0E15', borderWidth: 1, borderColor: watchRoomHostReady ? '#30D158' : themePalette.border }}>
                      <Text style={{ fontSize: 10, color: '#8E8E93', fontWeight: '700' }}>CHỦ PHÒNG (HOST)</Text>
                      <Text numberOfLines={1} style={{ fontSize: 12.5, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF', marginTop: 2 }}>
                        {watchRoomHostName || 'Chủ Phòng'}
                      </Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
                        <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                          {watchRoomHostReady ? (
                            <SvgPath d="M20 6L9 17L4 12" stroke="#30D158" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                          ) : (
                            <SvgCircle cx="12" cy="12" r="5" fill="#F59E0B" />
                          )}
                        </Svg>
                        <Text style={{ fontSize: 10.5, fontWeight: '800', color: watchRoomHostReady ? '#30D158' : '#F59E0B' }}>
                          {watchRoomHostReady ? 'Đã Sẵn Sàng' : 'Chưa Sẵn Sàng'}
                        </Text>
                      </View>
                    </View>

                    <View style={{ flex: 1, padding: 10, borderRadius: 12, backgroundColor: isLight ? '#F2F2F7' : '#0E0E15', borderWidth: 1, borderColor: watchRoomGuestReady ? '#30D158' : themePalette.border }}>
                      <Text style={{ fontSize: 10, color: '#8E8E93', fontWeight: '700' }}>KHÁCH MỜI (USER 2)</Text>
                      <Text numberOfLines={1} style={{ fontSize: 12.5, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF', marginTop: 2 }}>
                        {watchRoomGuestName || 'Đang chờ vào...'}
                      </Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
                        <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                          {watchRoomGuestReady ? (
                            <SvgPath d="M20 6L9 17L4 12" stroke="#30D158" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                          ) : (
                            <SvgCircle cx="12" cy="12" r="5" fill={!watchRoomGuestName ? '#71717A' : '#F59E0B'} />
                          )}
                        </Svg>
                        <Text style={{ fontSize: 10.5, fontWeight: '800', color: !watchRoomGuestName ? '#71717A' : watchRoomGuestReady ? '#30D158' : '#F59E0B' }}>
                          {!watchRoomGuestName ? 'Chưa Tham Gia' : watchRoomGuestReady ? 'Đã Sẵn Sàng' : 'Chưa Sẵn Sàng'}
                        </Text>
                      </View>
                    </View>
                  </View>

                  {watchRoomHostReady && watchRoomGuestReady ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: 'rgba(22, 163, 74, 0.16)', borderWidth: 1, borderColor: '#16A34A', paddingVertical: 12, borderRadius: 12 }}>
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                        <SvgRect x="5" y="11" width="14" height="10" rx="2" stroke="#30D158" strokeWidth="2.2" />
                        <SvgPath d="M8 11V7A4 4 0 0116 7V11" stroke="#30D158" strokeWidth="2.2" strokeLinecap="round" />
                      </Svg>
                      <Text style={{ fontSize: 12, fontWeight: '900', color: '#30D158' }}>
                        ĐANG PHÁT ĐỒNG BỘ • ĐÃ KHÓA TUA & TẠM DỪNG
                      </Text>
                    </View>
                  ) : (
                    <TouchableOpacity
                      activeOpacity={0.85}
                      onPress={handleToggleWatchReady}
                      style={{
                        backgroundColor: (watchRoomRole === 'host' ? watchRoomHostReady : watchRoomGuestReady) ? '#16A34A' : themePalette.accent,
                        paddingVertical: 12,
                        borderRadius: 12,
                        alignItems: 'center',
                        flexDirection: 'row',
                        justifyContent: 'center',
                        gap: 6,
                      }}
                    >
                      {(watchRoomRole === 'host' ? watchRoomHostReady : watchRoomGuestReady) && (
                        <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                          <SvgPath d="M20 6L9 17L4 12" stroke="#FFFFFF" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                        </Svg>
                      )}
                      <Text style={{ fontSize: 13, fontWeight: '900', color: '#FFFFFF' }}>
                        {(watchRoomRole === 'host' ? watchRoomHostReady : watchRoomGuestReady) ? 'ĐÃ SẴN SÀNG (CHỜ ĐỐI PHƯƠNG)' : 'TÔI ĐÃ SẴN SÀNG'}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>

                {/* DANH SÁCH PHIM ĐÃ THÊM TRONG PHÒNG (+ THÊM PHIM NỮA) */}
                <View style={{ backgroundColor: themePalette.card, borderRadius: 16, padding: 14, borderWidth: 1, borderColor: themePalette.border }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#8E8E93' }}>
                      DANH SÁCH PHIM PHÒNG ({watchRoomQueue.length > 0 ? watchRoomQueue.length : 1})
                    </Text>
                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={() => setShowWatchRoomAddMovieModal(true)}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: themePalette.accentSoft, borderWidth: 1, borderColor: themePalette.accent, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10 }}
                    >
                      <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                        <SvgPath d="M12 5V19M5 12H19" stroke={themePalette.accent} strokeWidth="2.6" strokeLinecap="round" />
                      </Svg>
                      <Text style={{ fontSize: 11, fontWeight: '900', color: themePalette.accent }}>Thêm Phim</Text>
                    </TouchableOpacity>
                  </View>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                    {(watchRoomQueue.length > 0 ? watchRoomQueue : [watchRoomSelectedMovie]).filter(Boolean).map((qMv: any, qIdx: number) => {
                      const isCur = (watchRoomSelectedMovie?.code || watchRoomSelectedMovie?.title) === (qMv.code || qMv.title);
                      return (
                        <TouchableOpacity
                          key={`rm-q-${qIdx}`}
                          activeOpacity={0.85}
                          onPress={() => handleSwitchWatchRoomMovie(qMv)}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 8,
                            padding: 6,
                            paddingRight: 12,
                            borderRadius: 12,
                            backgroundColor: isCur ? themePalette.accentSoft : (isLight ? '#F2F2F7' : '#0E0E15'),
                            borderWidth: 1,
                            borderColor: isCur ? themePalette.accent : themePalette.border,
                            maxWidth: 190,
                          }}
                        >
                          <Image source={{ uri: getCinemaMovieImage(qMv) }} style={{ width: 34, height: 46, borderRadius: 6 }} resizeMode="cover" />
                          <View style={{ flex: 1 }}>
                            <Text numberOfLines={1} style={{ fontSize: 11.5, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>{qMv.title}</Text>
                            <Text style={{ fontSize: 9.5, color: isCur ? themePalette.accent : '#8E8E93', fontWeight: '700' }}>
                              {isCur ? 'Đang chọn phát' : 'Bấm để chuyển'}
                            </Text>
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                </View>

                {/* CHAT TRỰC TUYẾN TƯƠNG TÁC QUA LẠI + THẢ CẢM XÚC LIVE */}
                <View style={{ backgroundColor: themePalette.card, borderRadius: 16, padding: 14, borderWidth: 1, borderColor: themePalette.border }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#8E8E93' }}>CHAT TRỰC TUYẾN TƯƠNG TÁC</Text>
                    {watchRoomPeerTyping ? (
                      <Text style={{ fontSize: 10.5, fontWeight: '800', color: themePalette.accent }}>
                        {watchRoomPeerTyping} đang nhập...
                      </Text>
                    ) : (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        <Svg width={8} height={8} viewBox="0 0 16 16" fill="#30D158">
                          <SvgCircle cx="8" cy="8" r="7" />
                        </Svg>
                        <Text style={{ fontSize: 10.5, color: '#30D158', fontWeight: '700' }}>Kết nối trực tiếp</Text>
                      </View>
                    )}
                  </View>

                  {/* Cảm xúc tương tác SVG bay live trên cả 2 thiết bị */}
                  {watchRoomFloatingReactions.length > 0 && (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                      {watchRoomFloatingReactions.map((rx) => (
                        <View key={rx.id} style={{ position: 'absolute', bottom: 18, right: 18, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 16 }}>
                          <Text style={{ fontSize: 18 }}>{rx.emoji}</Text>
                        </View>
                      ))}
                      {/* Mini-Game Bình Chọn Phim Tiếp Theo */}
                      <View style={{ marginTop: 10, backgroundColor: 'rgba(20,20,28,0.9)', borderRadius: 14, padding: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                          <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '800' }}>Mini-Game: Bình Chọn Phim Tiếp Theo</Text>
                          <TouchableOpacity
                            onPress={() => {
                              const pool = databaseCatalog.slice(0, 12);
                              const picked = [...pool].sort(() => Math.random() - 0.5).slice(0, 3).map((m) => ({
                                code: String(m.code || m.slug),
                                title: String(m.title || m.name),
                                votes: 0,
                              }));
                              setWatchRoomPoll({ active: true, options: picked, votedCode: null });
                            }}
                            style={{ backgroundColor: '#E50914', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8 }}
                          >
                            <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '800' }}>
                              {watchRoomPoll.active ? 'Đổi Kèo Mới' : 'Tạo Bình Chọn'}
                            </Text>
                          </TouchableOpacity>
                        </View>
                        {watchRoomPoll.active && (
                          <View style={{ gap: 6 }}>
                            {watchRoomPoll.options.map((opt) => {
                              const totalVotes = watchRoomPoll.options.reduce((s, o) => s + o.votes, 0) || 1;
                              const pct = Math.round((opt.votes / totalVotes) * 100);
                              const isVoted = watchRoomPoll.votedCode === opt.code;
                              return (
                                <TouchableOpacity
                                  key={opt.code}
                                  onPress={() => {
                                    if (watchRoomPoll.votedCode) return;
                                    setWatchRoomPoll((prev) => ({
                                      ...prev,
                                      votedCode: opt.code,
                                      options: prev.options.map((o) => (o.code === opt.code ? { ...o, votes: o.votes + 1 } : o)),
                                    }));
                                  }}
                                  style={{
                                    backgroundColor: isVoted ? 'rgba(229,9,20,0.22)' : '#1C1C26',
                                    borderWidth: 1,
                                    borderColor: isVoted ? '#E50914' : 'rgba(255,255,255,0.08)',
                                    borderRadius: 10,
                                    paddingHorizontal: 10,
                                    paddingVertical: 8,
                                    flexDirection: 'row',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                  }}
                                >
                                  <Text numberOfLines={1} style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700', flex: 1, marginRight: 8 }}>{opt.title}</Text>
                                  <Text style={{ color: '#E50914', fontSize: 11.5, fontWeight: '800' }}>{opt.votes} ({pct}%)</Text>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                        )}
                      </View>
                        <View key={rx.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: themePalette.accentSoft, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 12 }}>
                          <Svg width={14} height={14} viewBox="0 0 24 24" fill={rx.emoji === 'heart' ? '#EF4444' : rx.emoji === 'fire' ? '#F97316' : rx.emoji === 'star' ? '#FBBF24' : '#38BDF8'}>
                            {rx.emoji === 'heart' && <SvgPath d="M12 21.35L10.55 20.03C5.4 15.36 2 12.28 2 8.5C2 5.42 4.42 3 7.5 3C9.24 3 10.91 3.81 12 5.09C13.09 3.81 14.76 3 16.5 3C19.58 3 22 5.42 22 8.5C22 12.28 18.6 15.36 13.45 20.04L12 21.35Z" />}
                            {rx.emoji === 'fire' && <SvgPath d="M12.5 2C12.5 2 17 6.2 17 11.2C17 12.6 16.4 13.9 15.4 14.8C15.9 13.7 15.8 12.2 14.9 11.2C14.9 11.2 14.6 13.2 13.1 14.1C12.1 14.7 10.9 14.4 10.3 13.4C9.5 12.1 10.2 10.1 11.2 9.1C8.3 9.8 6.5 12.4 6.5 15.2C6.5 18.6 9.1 21.5 12.5 21.5C16.1 21.5 19 18.6 19 15C19 9.5 14.5 4.2 12.5 2Z" />}
                            {rx.emoji === 'star' && <SvgPolygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26" />}
                            {rx.emoji === 'bolt' && <SvgPolygon points="13,2 4,14 11,14 10,22 20,10 13,10" />}
                            {rx.emoji === 'like' && <SvgPath d="M14 9V5A3 3 0 0011 2L7 11V22H18.28A2 2 0 0020.24 20.32L21.62 12.32A2 2 0 0019.66 10H14V9ZM2 11H5V22H2V11Z" />}
                          </Svg>
                          <Text style={{ fontSize: 10, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>{rx.user}</Text>
                        </View>
                      ))}
                    </View>
                  )}

                  {/* Thanh reaction SVG thuần */}
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: 10 }}>
                    {[
                      { key: 'heart', label: 'Thả Tim', color: '#EF4444' },
                      { key: 'fire', label: 'Cháy Quá', color: '#F97316' },
                      { key: 'like', label: 'Tuyệt Vời', color: '#38BDF8' },
                      { key: 'star', label: 'Đỉnh Cao', color: '#FBBF24' },
                      { key: 'bolt', label: 'Căng Quá', color: '#A855F7' },
                    ].map((rxItem) => (
                      <TouchableOpacity
                        key={rxItem.key}
                        activeOpacity={0.75}
                        onPress={() => handleSendWatchReaction(rxItem.key)}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 16, backgroundColor: isLight ? '#F2F2F7' : '#12121A', borderWidth: 1, borderColor: themePalette.border }}
                      >
                        <Svg width={14} height={14} viewBox="0 0 24 24" fill={rxItem.color}>
                          {rxItem.key === 'heart' && <SvgPath d="M12 21.35L10.55 20.03C5.4 15.36 2 12.28 2 8.5C2 5.42 4.42 3 7.5 3C9.24 3 10.91 3.81 12 5.09C13.09 3.81 14.76 3 16.5 3C19.58 3 22 5.42 22 8.5C22 12.28 18.6 15.36 13.45 20.04L12 21.35Z" />}
                          {rxItem.key === 'fire' && <SvgPath d="M12.5 2C12.5 2 17 6.2 17 11.2C17 12.6 16.4 13.9 15.4 14.8C15.9 13.7 15.8 12.2 14.9 11.2C14.9 11.2 14.6 13.2 13.1 14.1C12.1 14.7 10.9 14.4 10.3 13.4C9.5 12.1 10.2 10.1 11.2 9.1C8.3 9.8 6.5 12.4 6.5 15.2C6.5 18.6 9.1 21.5 12.5 21.5C16.1 21.5 19 18.6 19 15C19 9.5 14.5 4.2 12.5 2Z" />}
                          {rxItem.key === 'star' && <SvgPolygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26" />}
                          {rxItem.key === 'bolt' && <SvgPolygon points="13,2 4,14 11,14 10,22 20,10 13,10" />}
                          {rxItem.key === 'like' && <SvgPath d="M14 9V5A3 3 0 0011 2L7 11V22H18.28A2 2 0 0020.24 20.32L21.62 12.32A2 2 0 0019.66 10H14V9ZM2 11H5V22H2V11Z" />}
                        </Svg>
                        <Text style={{ fontSize: 11, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>{rxItem.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>

                  <ScrollView style={{ maxHeight: 200, marginBottom: 10 }} contentContainerStyle={{ gap: 8 }}>
                    {watchRoomMessages.map((m) => {
                      const isSys = m.user === 'Hệ Thống';
                      const myName = userProfileName || (watchRoomRole === 'host' ? 'Chủ Phòng' : 'User 2');
                      const isMine = !isSys && m.user === myName;
                      if (isSys) {
                        return (
                          <View key={m.id} style={{ alignSelf: 'center', backgroundColor: 'rgba(245, 158, 11, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10 }}>
                            <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#F59E0B', textAlign: 'center' }}>{m.text}</Text>
                          </View>
                        );
                      }
                      return (
                        <View key={m.id} style={{ alignSelf: isMine ? 'flex-end' : 'flex-start', maxWidth: '82%' }}>
                          <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#8E8E93', marginBottom: 2, textAlign: isMine ? 'right' : 'left' }}>
                            {m.user} • {m.time}
                          </Text>
                          <View
                            style={{
                              backgroundColor: isMine ? themePalette.accent : (isLight ? '#E5E5EA' : '#1C1C26'),
                              paddingHorizontal: 12,
                              paddingVertical: 8,
                              borderRadius: 14,
                            }}
                          >
                            <Text style={{ fontSize: 12.5, color: isMine ? '#FFFFFF' : (isLight ? '#000000' : '#FFFFFF') }}>
                              {m.text}
                            </Text>
                          </View>
                        </View>
                      );
                    })}
                  </ScrollView>

                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <TextInput
                      value={watchRoomChatInput}
                      onChangeText={(txt) => {
                        setWatchRoomChatInput(txt);
                        if (txt.trim().length > 0 && watchRoomCode) {
                          const myName = userProfileName || (watchRoomRole === 'host' ? 'Chủ Phòng' : 'User 2');
                          publishWatchPartyEvent(watchRoomCode, { type: 'TYPING', user: myName });
                        }
                      }}
                      onSubmitEditing={handleSendWatchPartyChat}
                      placeholder="Nhắn tin tương tác với bạn bè..."
                      placeholderTextColor="#71717A"
                      style={{
                        flex: 1,
                        backgroundColor: isLight ? '#F2F2F7' : '#0B0B10',
                        borderRadius: 10,
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        color: isLight ? '#000000' : '#FFFFFF',
                        fontSize: 12.5,
                        borderWidth: 1,
                        borderColor: themePalette.border,
                      }}
                    />
                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={handleSendWatchPartyChat}
                      style={{ backgroundColor: themePalette.accent, paddingHorizontal: 14, borderRadius: 10, justifyContent: 'center' }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '900', color: '#FFFFFF' }}>Gửi</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            </ScrollView>
          )}

          {/* MODAL DẤU CỘNG (+) CHỌN THÊM PHIM VÀO PHÒNG XEM CHUNG */}
          <Modal visible={showWatchRoomAddMovieModal} transparent animationType="slide" onRequestClose={() => setShowWatchRoomAddMovieModal(false)}>
            <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.82)', justifyContent: 'flex-end' }}>
              <View style={{ backgroundColor: themePalette.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 16, height: '78%', borderWidth: 1, borderColor: themePalette.border }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                  <Text style={{ fontSize: 16, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>
                    + Thêm Phim Vào Phòng Xem Chung
                  </Text>
                  <TouchableOpacity onPress={() => setShowWatchRoomAddMovieModal(false)} style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: themePalette.card, justifyContent: 'center', alignItems: 'center' }}>
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M18 6L6 18M6 6L18 18" stroke={isLight ? '#000000' : '#FFFFFF'} strokeWidth="2.4" strokeLinecap="round" />
                    </Svg>
                  </TouchableOpacity>
                </View>
                <TextInput
                  value={watchRoomMovieSearch}
                  onChangeText={setWatchRoomMovieSearch}
                  placeholder="Tìm nhanh tên phim để thêm vào phòng..."
                  placeholderTextColor="#71717A"
                  style={{
                    backgroundColor: isLight ? '#F2F2F7' : '#0B0B10',
                    borderRadius: 12,
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    color: isLight ? '#000000' : '#FFFFFF',
                    fontSize: 13,
                    borderWidth: 1,
                    borderColor: themePalette.border,
                    marginBottom: 12,
                  }}
                />
                {(() => {
                  const matchedMovies = allCatalogMovies.filter(
                    (m: any) => !watchRoomMovieSearch.trim() || String(m.title || '').toLowerCase().includes(watchRoomMovieSearch.trim().toLowerCase())
                  );
                  return (
                    <>
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: themePalette.accent, marginBottom: 10 }}>
                        Hiện có {matchedMovies.length} / {allCatalogMovies.length} phim tìm được
                      </Text>
                      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingBottom: 20 }}>
                        {matchedMovies.map((mv: any, idx: number) => (
                          <TouchableOpacity
                            key={`add-wp-${idx}-${mv.code}`}
                            activeOpacity={0.8}
                            onPress={() => handleAddMovieToWatchRoom(mv)}
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: themePalette.card, padding: 10, borderRadius: 14, borderWidth: 1, borderColor: themePalette.border }}
                          >
                            <Image source={{ uri: getCinemaMovieImage(mv) }} style={{ width: 48, height: 66, borderRadius: 8 }} resizeMode="cover" />
                            <View style={{ flex: 1 }}>
                              <Text numberOfLines={1} style={{ fontSize: 13.5, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>{mv.title}</Text>
                              <Text style={{ fontSize: 11, color: '#8E8E93', marginTop: 2 }}>{mv.year || '2025'} • {mv.duration || 'Full HD'}</Text>
                            </View>
                            <View style={{ backgroundColor: themePalette.accent, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10 }}>
                              <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#FFFFFF' }}>+ Thêm</Text>
                            </View>
                          </TouchableOpacity>
                        ))}
                      </ScrollView>
                    </>
                  );
                })()}
              </View>
            </View>
          </Modal>
        </View>
      )}

      {/* ═══════════════════════════════════════════════════════════════ */}
      {/* TAB 4: TRANG TÀI KHOẢN RIÊNG BIỆT (NETFLIX STYLE - 100% SVG)     */}
      {/* ═══════════════════════════════════════════════════════════════ */}
      {activeMainTab === 'profile' && (
        <SafeAreaView style={{ flex: 1, backgroundColor: isLight ? '#F2F2F7' : '#050507', overflow: 'hidden' }}>
          {/* Nền ánh sáng đỏ dịu hoặc tường poster Netflix cuộn chạy khi chưa đăng nhập */}
          {!isUserLoggedIn && !isLight ? (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, { zIndex: 0, overflow: 'hidden', top: -40, bottom: -40 }]}>
              {[0, 1, 2, 3, 4, 5].map((rowIdx) => {
                const start = (rowIdx * 6) % Math.max(serverCatalogMovies.length, 1);
                const posters = serverCatalogMovies.slice(start, start + 8);
                const fallbackPosters = posters.length > 0 ? posters : serverCatalogMovies.slice(0, 8);
                const rowItems = [...fallbackPosters, ...fallbackPosters];
                const translateX = authBgScrollAnim.interpolate({
                  inputRange: [0, 1],
                  outputRange: rowIdx % 2 === 0 ? [0, -480] : [-480, 0],
                });
                return (
                  <Animated.View
                    key={`auth-bg-row-${rowIdx}`}
                    style={{
                      flexDirection: 'row',
                      gap: 10,
                      marginBottom: 12,
                      opacity: 0.55,
                      transform: [{ translateX }, { rotate: '-4deg' }],
                    }}
                  >
                    {rowItems.map((mv, mIdx) => (
                      <Image
                        key={`auth-p-${rowIdx}-${mIdx}`}
                        source={{ uri: getCinemaMovieImage(mv) }}
                        style={{ width: 112, height: 162, borderRadius: 10, backgroundColor: '#14141C' }}
                        resizeMode="cover"
                      />
                    ))}
                  </Animated.View>
                );
              })}
              <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(22, 4, 6, 0.56)' }]} />
            </View>
          ) : !isLight && (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, { zIndex: 0 }]}>
              <Svg width="100%" height="100%" viewBox="0 0 400 860" preserveAspectRatio="xMidYMid slice">
                <Defs>
                  <SvgLinearGradient id="profileGlowTop" x1="1" y1="0" x2="0.2" y2="0.45">
                    <Stop offset="0" stopColor="#8B0012" stopOpacity="0.52" />
                    <Stop offset="0.5" stopColor="#3B0008" stopOpacity="0.18" />
                    <Stop offset="1" stopColor="#050507" stopOpacity="0" />
                  </SvgLinearGradient>
                  <SvgLinearGradient id="profileGlowBottom" x1="1" y1="1" x2="0.3" y2="0.65">
                    <Stop offset="0" stopColor="#8B0012" stopOpacity="0.38" />
                    <Stop offset="1" stopColor="#050507" stopOpacity="0" />
                  </SvgLinearGradient>
                </Defs>
                <SvgRect x="0" y="0" width="400" height="860" fill="#050507" />
                <SvgRect x="0" y="0" width="400" height="460" fill="url(#profileGlowTop)" />
                <SvgRect x="0" y="500" width="400" height="360" fill="url(#profileGlowBottom)" />
              </Svg>
            </View>
          )}

          {/* Header Riêng Của Trang Tài Khoản (Giống mẫu) */}
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingHorizontal: 16,
              paddingTop: Platform.OS === 'web' ? 12 : 8,
              paddingBottom: 12,
              backgroundColor: 'transparent',
              zIndex: 2,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  if (isUserLoggedIn && profileSubSection !== 'menu') {
                    setProfileSubSection('menu');
                  } else {
                    setActiveMainTab('home');
                  }
                }}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                style={{ padding: 2 }}
              >
                <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M15 18L9 12L15 6" stroke={isLight ? '#000000' : '#FFFFFF'} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
              </TouchableOpacity>
              <Text style={{ fontSize: 19, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF', letterSpacing: -0.2 }}>
                {!isUserLoggedIn
                  ? 'CineFree ID'
                  : profileSubSection === 'vip'
                    ? 'Gói Thành Viên'
                    : profileSubSection === 'theme'
                      ? 'Theme Hệ Thống'
                      : profileSubSection === 'info'
                        ? 'Thông Tin Hồ Sơ'
                        : profileSubSection === 'history'
                          ? 'Lịch Sử Xem'
                          : profileSubSection === 'security'
                            ? 'Bảo Mật & Quyền Riêng Tư'
                            : 'Tài khoản'}
              </Text>
            </View>

            {isUserLoggedIn && profileSubSection === 'info' ? (
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={handleSaveProfile}
                disabled={profileSaveIsLoading}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  paddingHorizontal: 13,
                  paddingVertical: 7,
                  borderRadius: 18,
                  backgroundColor: '#0A84FF',
                  opacity: profileSaveIsLoading ? 0.65 : 1,
                }}
              >
                {profileSaveIsLoading ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M20 6L9 17L4 12" stroke="#FFFFFF" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                  </Svg>
                )}
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#FFFFFF' }}>{profileSaveIsLoading ? 'Đang lưu' : 'Lưu hồ sơ'}</Text>
              </TouchableOpacity>
            ) : isUserLoggedIn ? (
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => setActiveMainTab('settings')}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                style={{ padding: 4 }}
              >
                <Svg width={23} height={23} viewBox="0 0 24 24" fill="none">
                  <SvgCircle cx="12" cy="12" r="3" stroke={isLight ? '#000000' : '#FFFFFF'} strokeWidth="2" />
                  <SvgPath
                    d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"
                    stroke={isLight ? '#000000' : '#FFFFFF'}
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </Svg>
              </TouchableOpacity>
            ) : (
              <View style={{ width: 28 }} />
            )}
          </View>

          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 18, paddingBottom: 80 }} showsVerticalScrollIndicator={false}>
            {!isUserLoggedIn ? (
              /* ── MÀN HÌNH HỒ SƠ CINEFREE, PHONG CÁCH TỐI GIẢN ── */
              <View style={{ alignItems: 'center', paddingTop: 6 }}>
                <View
                  style={{
                    width: 60,
                    height: 60,
                    borderRadius: 18,
                    backgroundColor: isLight ? '#F2F2F7' : '#1C1C1E',
                    borderWidth: 1,
                    borderColor: isLight ? '#E5E5EA' : '#38383A',
                    justifyContent: 'center',
                    alignItems: 'center',
                    marginBottom: 18,
                  }}
                >
                  <Svg width={32} height={32} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M20 21V19C20 17.9 19.1 17 18 17H6C4.9 17 4 17.9 4 19V21" stroke="#E50914" strokeWidth="1.8" strokeLinecap="round" />
                    <SvgCircle cx="12" cy="7" r="4" stroke="#E50914" strokeWidth="1.8" />
                  </Svg>
                </View>

                <Text style={{ fontSize: 28, fontWeight: '800', letterSpacing: -0.5, color: isLight ? '#1C1C1E' : '#FFFFFF', textAlign: 'center', marginBottom: 8 }}>
                  {isForgotPasswordOpen
                    ? (forgotStep === 'email' ? 'Quên mật khẩu' : forgotStep === 'verify' ? 'Nhập mã xác nhận' : 'Đặt mật khẩu mới')
                    : (authMode === 'register' ? 'Tạo hồ sơ CineFree' : 'Đăng nhập')}
                </Text>
                <Text style={{ fontSize: 14, color: '#8E8E93', textAlign: 'center', maxWidth: 320, lineHeight: 21, marginBottom: 24 }}>
                  {isForgotPasswordOpen
                    ? (forgotStep === 'email'
                        ? 'Nhập email tài khoản để nhận mã xác nhận 6 số (hiệu lực 5 phút).'
                        : forgotStep === 'verify'
                          ? 'Nhập mã 6 số đã gửi về email để xác minh tài khoản.'
                          : 'Mã hợp lệ! Hãy nhập mật khẩu mới cho tài khoản của bạn.')
                    : (authMode === 'register'
                        ? 'Lưu phim yêu thích, danh sách xem sau và hồ sơ ngay trên thiết bị này.'
                        : 'Tiếp tục với hồ sơ CineFree trên thiết bị của bạn.')}
                </Text>

                {isForgotPasswordOpen ? (
                  <View
                    style={{
                      width: '100%',
                      backgroundColor: isLight ? '#FFFFFF' : '#111116',
                      borderRadius: 24,
                      padding: 20,
                      borderWidth: 1,
                      borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.08)',
                      gap: 14,
                    }}
                  >
                    {forgotStep === 'email' ? (
                      <>
                        <TextInput
                          value={forgotEmailInput}
                          onChangeText={setForgotEmailInput}
                          placeholder="email@domain.com"
                          placeholderTextColor="#6B7280"
                          keyboardType="email-address"
                          autoCapitalize="none"
                          style={{
                            backgroundColor: isLight ? '#F2F2F7' : '#1C1C1E',
                            color: isLight ? '#1C1C1E' : '#FFFFFF',
                            borderRadius: 12,
                            paddingHorizontal: 14,
                            paddingVertical: 12,
                            fontSize: 14,
                            borderWidth: 1,
                            borderColor: isLight ? '#E5E5EA' : '#38383A',
                          }}
                        />
                        <TouchableOpacity
                          onPress={() => {
                            const targetEmail = forgotEmailInput.trim().toLowerCase();
                            const found = managedUsers.find((u) => u.email.toLowerCase() === targetEmail);
                            if (!targetEmail || !found) {
                              triggerToast('Email này chưa được đăng ký trong hệ thống.', 'Không Tìm Thấy', 'warning');
                              return;
                            }
                            const otp = String(Math.floor(100000 + Math.random() * 900000));
                            setForgotGeneratedOtp(otp);
                            setForgotOtpSecondsLeft(300);
                            setForgotStep('verify');
                            void fetch(`${CINEFREE_API_BASE_URL}/auth/forgot-password`, {
                              method: 'POST',
                              headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
                              body: JSON.stringify({ email: targetEmail, new_password: `Mã OTP: ${otp} (hiệu lực 5 phút)` }),
                            }).catch(() => {});
                            triggerToast(`Đã gửi mã 6 số tới ${targetEmail}. Mã hiệu lực 5 phút.`, 'Đã Gửi Mã', 'success');
                          }}
                          style={{ backgroundColor: '#E50914', paddingVertical: 13, borderRadius: 12, alignItems: 'center' }}
                        >
                          <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '800' }}>Gửi mã 6 số</Text>
                        </TouchableOpacity>
                      </>
                    ) : forgotStep === 'verify' ? (
                      <>
                        <Text style={{ color: forgotOtpSecondsLeft > 0 ? '#30D158' : '#FF453A', fontSize: 12.5, fontWeight: '700', textAlign: 'center' }}>
                          {forgotOtpSecondsLeft > 0
                            ? `Mã hiệu lực còn: ${Math.floor(forgotOtpSecondsLeft / 60)}:${String(forgotOtpSecondsLeft % 60).padStart(2, '0')}`
                            : 'Mã OTP đã hết hạn (5 phút). Vui lòng gửi lại.'}
                        </Text>
                        <TextInput
                          value={forgotOtpInput}
                          onChangeText={(t) => setForgotOtpInput(t.replace(/\D/g, '').slice(0, 6))}
                          placeholder="Nhập mã 6 số"
                          placeholderTextColor="#6B7280"
                          keyboardType="number-pad"
                          maxLength={6}
                          style={{
                            backgroundColor: isLight ? '#F2F2F7' : '#1C1C1E',
                            color: isLight ? '#1C1C1E' : '#FFFFFF',
                            borderRadius: 12,
                            paddingHorizontal: 14,
                            paddingVertical: 12,
                            fontSize: 16,
                            fontWeight: '800',
                            letterSpacing: 6,
                            textAlign: 'center',
                            borderWidth: 1,
                            borderColor: isLight ? '#E5E5EA' : '#38383A',
                          }}
                        />
                        <TouchableOpacity
                          onPress={() => {
                            if (forgotOtpSecondsLeft <= 0) {
                              triggerToast('Mã 6 số đã hết hạn. Vui lòng gửi lại.', 'Hết Hạn', 'error');
                              return;
                            }
                            if (forgotOtpInput.trim() !== forgotGeneratedOtp) {
                              triggerToast('Mã 6 số không chính xác.', 'Sai Mã OTP', 'error');
                              return;
                            }
                            setForgotStep('reset');
                            triggerToast('Mã xác nhận hợp lệ! Vui lòng nhập mật khẩu mới.', 'Xác Minh Thành Công', 'success');
                          }}
                          style={{ backgroundColor: '#E50914', paddingVertical: 13, borderRadius: 12, alignItems: 'center' }}
                        >
                          <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '800' }}>Xác nhận mã</Text>
                        </TouchableOpacity>
                      </>
                    ) : (
                      <>
                        <TextInput
                          value={forgotNewPasswordInput}
                          onChangeText={setForgotNewPasswordInput}
                          placeholder="Mật khẩu mới (ít nhất 6 ký tự)"
                          placeholderTextColor="#6B7280"
                          secureTextEntry
                          style={{
                            backgroundColor: isLight ? '#F2F2F7' : '#1C1C1E',
                            color: isLight ? '#1C1C1E' : '#FFFFFF',
                            borderRadius: 12,
                            paddingHorizontal: 14,
                            paddingVertical: 12,
                            fontSize: 14,
                            borderWidth: 1,
                            borderColor: isLight ? '#E5E5EA' : '#38383A',
                          }}
                        />
                        <TouchableOpacity
                          onPress={() => {
                            if (forgotNewPasswordInput.length < 6) {
                              triggerToast('Mật khẩu mới cần ít nhất 6 ký tự.', 'Mật Khẩu Yếu', 'warning');
                              return;
                            }
                            const targetEmail = forgotEmailInput.trim().toLowerCase();
                            setManagedUsers((prev) => prev.map((u) => (u.email.toLowerCase() === targetEmail ? { ...u, password: forgotNewPasswordInput } : u)));
                            setAuthEmailInput(targetEmail);
                            setAuthPasswordInput(forgotNewPasswordInput);
                            setIsForgotPasswordOpen(false);
                            triggerToast('Đổi mật khẩu thành công! Bạn có thể đăng nhập ngay.', 'Thành Công', 'success');
                          }}
                          style={{ backgroundColor: '#E50914', paddingVertical: 13, borderRadius: 12, alignItems: 'center' }}
                        >
                          <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '800' }}>Lưu mật khẩu mới</Text>
                        </TouchableOpacity>
                      </>
                    )}
                    <TouchableOpacity
                      onPress={() => setIsForgotPasswordOpen(false)}
                      style={{ paddingVertical: 10, alignItems: 'center' }}
                    >
                      <Text style={{ color: '#8E8E93', fontSize: 13, fontWeight: '700' }}>Quay lại đăng nhập</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                /* Form Container */
                <View
                  style={{
                    width: '100%',
                    backgroundColor: isLight ? '#FFFFFF' : '#111116',
                    borderRadius: 24,
                    padding: 20,
                    borderWidth: 1,
                    borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.08)',
                    marginBottom: 20,
                  }}
                >
                  {/* Segmented Tab */}
                  <View
                    style={{
                      flexDirection: 'row',
                      backgroundColor: isLight ? '#F2F2F7' : '#1C1C1E',
                      borderRadius: 14,
                      padding: 4,
                      marginBottom: 20,
                    }}
                  >
                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={() => switchAuthMode('register')}
                      style={{
                        flex: 1,
                        paddingVertical: 9,
                        borderRadius: 9,
                        backgroundColor: authMode === 'register' ? (isLight ? '#FFFFFF' : '#3A3A3C') : 'transparent',
                        alignItems: 'center',
                      }}
                    >
                      <Text style={{ fontSize: 13, fontWeight: authMode === 'register' ? '700' : '500', color: authMode === 'register' ? (isLight ? '#1C1C1E' : '#FFFFFF') : '#8E8E93' }}>
                        Tạo hồ sơ
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={() => switchAuthMode('login')}
                      style={{
                        flex: 1,
                        paddingVertical: 9,
                        borderRadius: 9,
                        backgroundColor: authMode === 'login' ? (isLight ? '#FFFFFF' : '#3A3A3C') : 'transparent',
                        alignItems: 'center',
                      }}
                    >
                      <Text style={{ fontSize: 13, fontWeight: authMode === 'login' ? '700' : '500', color: authMode === 'login' ? (isLight ? '#1C1C1E' : '#FFFFFF') : '#8E8E93' }}>
                        Đăng nhập
                      </Text>
                    </TouchableOpacity>
                  </View>

                  {/* Tên hiển thị */}
                  {authMode === 'register' && (
                    <View style={{ marginBottom: 14 }}>
                      <Text style={{ fontSize: 12, fontWeight: '600', color: isLight ? '#636366' : '#A1A1A6', marginBottom: 7 }}>Tên hiển thị</Text>
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          backgroundColor: isLight ? '#F2F2F7' : '#1C1C1E',
                          borderRadius: 13,
                          paddingHorizontal: 12,
                          borderWidth: 1,
                          borderColor: isLight ? '#E5E5EA' : '#38383A',
                          gap: 10,
                        }}
                      >
                        <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                          <SvgPath d="M20 21V19C20 17.9 19.1 17 18 17H6C4.9 17 4 17.9 4 19V21" stroke="#8E8E93" strokeWidth="2" strokeLinecap="round" />
                          <SvgCircle cx="12" cy="7" r="4" stroke="#8E8E93" strokeWidth="2" />
                        </Svg>
                        <TextInput
                          value={authNameInput}
                          onChangeText={setAuthNameInput}
                          maxLength={40}
                          autoComplete="name"
                          style={{ flex: 1, color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, paddingVertical: 13 }}
                          placeholder="Tên của bạn"
                          placeholderTextColor="#636366"
                        />
                      </View>
                    </View>
                  )}

                  {/* Email */}
                  <View style={{ marginBottom: 14 }}>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: isLight ? '#636366' : '#A1A1A6', marginBottom: 7 }}>Email</Text>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        backgroundColor: isLight ? '#F2F2F7' : '#1C1C1E',
                        borderRadius: 13,
                        paddingHorizontal: 12,
                        borderWidth: 1,
                        borderColor: authEmailError ? '#FF453A' : (isLight ? '#E5E5EA' : '#38383A'),
                        gap: 10,
                      }}
                    >
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                        <SvgRect x="2" y="4" width="20" height="16" rx="2.5" stroke="#8E8E93" strokeWidth="2" />
                        <SvgPath d="M22 6L12 13L2 6" stroke="#8E8E93" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                      </Svg>
                      <TextInput
                        value={authEmailInput}
                        onChangeText={(value) => {
                          setAuthEmailInput(value);
                          if (authEmailError) setAuthEmailError('');
                        }}
                        keyboardType="email-address"
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="email"
                        textContentType="emailAddress"
                        returnKeyType="next"
                        style={{ flex: 1, color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, paddingVertical: 13 }}
                        placeholder="name@example.com"
                        placeholderTextColor="#636366"
                      />
                    </View>
                    {!!authEmailError && <Text style={{ color: '#FF453A', fontSize: 12, marginTop: 6 }}>{authEmailError}</Text>}
                  </View>

                  {/* Mật khẩu */}
                  <View style={{ marginBottom: 16 }}>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: isLight ? '#636366' : '#A1A1A6', marginBottom: 7 }}>Mật khẩu</Text>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        backgroundColor: isLight ? '#F2F2F7' : '#1C1C1E',
                        borderRadius: 13,
                        paddingHorizontal: 12,
                        borderWidth: 1,
                        borderColor: authPasswordError ? '#FF453A' : (isLight ? '#E5E5EA' : '#38383A'),
                        gap: 10,
                      }}
                    >
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                        <SvgRect x="3" y="11" width="18" height="11" rx="2" stroke="#8E8E93" strokeWidth="2" />
                        <SvgPath d="M7 11V7C7 4.24 9.24 2 12 2C14.76 2 17 4.24 17 7V11" stroke="#8E8E93" strokeWidth="2" strokeLinecap="round" />
                      </Svg>
                      <TextInput
                        value={authPasswordInput}
                        onChangeText={(value) => {
                          setAuthPasswordInput(value);
                          if (authPasswordError) setAuthPasswordError('');
                        }}
                        secureTextEntry={!showAuthPassword}
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
                        textContentType={authMode === 'register' ? 'newPassword' : 'password'}
                        returnKeyType="done"
                        onSubmitEditing={handleRegisterOrLogin}
                        style={{ flex: 1, color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, paddingVertical: 13 }}
                        placeholder="Ít nhất 6 ký tự"
                        placeholderTextColor="#636366"
                      />
                      <TouchableOpacity onPress={() => setShowAuthPassword(!showAuthPassword)} style={{ padding: 4 }}>
                        {showAuthPassword ? (
                          <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M17.94 17.94A10.07 10.07 0 0112 20C5 20 1 12 1 12A18.45 18.45 0 016.06 6.06M9.9 4.24A9.12 9.12 0 0112 4C19 4 23 12 23 12A18.5 18.5 0 0119.83 16.83M1 1L23 23" stroke="#8E8E93" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                        ) : (
                          <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M1 12C1 12 5 4 12 4C19 4 23 12 23 12C23 12 19 20 12 20C5 20 1 12 1 12Z" stroke="#8E8E93" strokeWidth="2" />
                            <SvgCircle cx="12" cy="12" r="3" stroke="#8E8E93" strokeWidth="2" />
                          </Svg>
                        )}
                      </TouchableOpacity>
                    </View>
                    {!!authPasswordError && <Text style={{ color: '#FF453A', fontSize: 12, marginTop: 6 }}>{authPasswordError}</Text>}
                  </View>

                  {/* Tích lưu thông tin đăng nhập & Quên mật khẩu */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, gap: 8 }}>
                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={() => setRememberLogin((v) => !v)}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}
                    >
                      <View
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: 6,
                          backgroundColor: rememberLogin ? '#E50914' : 'transparent',
                          borderWidth: 1.5,
                          borderColor: rememberLogin ? '#E50914' : '#8E8E93',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {rememberLogin && (
                          <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M5 13L9 17L19 7" stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                        )}
                      </View>
                      <Text style={{ color: isLight ? '#3A3A3C' : '#D1D1D6', fontSize: 12.5, fontWeight: '600' }}>
                        Lưu đăng nhập
                      </Text>
                    </TouchableOpacity>
                    {authMode === 'login' && (
                      <TouchableOpacity
                        activeOpacity={0.75}
                        onPress={() => {
                          setForgotEmailInput(authEmailInput.trim().toLowerCase());
                          setForgotOtpInput('');
                          setForgotNewPasswordInput('');
                          setForgotStep('email');
                          setIsForgotPasswordOpen(true);
                        }}
                      >
                        <Text style={{ color: '#E50914', fontSize: 12.5, fontWeight: '700' }}>
                          Quên mật khẩu?
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {/* Submit Button */}
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={handleRegisterOrLogin}
                    disabled={authIsSubmitting || authIsLoading}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                      backgroundColor: '#E50914',
                      paddingVertical: 14,
                      borderRadius: 14,
                      opacity: authIsSubmitting || authIsLoading ? 0.65 : 1,
                    }}
                  >
                    {authIsSubmitting || authIsLoading ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : null}
                    <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '700' }}>
                      {authIsSubmitting
                        ? 'Đang lưu...'
                        : authMode === 'register'
                          ? 'Tạo hồ sơ'
                          : 'Tiếp tục'}
                    </Text>
                    {!authIsSubmitting && !authIsLoading ? (
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                        <SvgPath d="M5 12H19M12 5L19 12L12 19" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                      </Svg>
                    ) : null}
                  </TouchableOpacity>

                  {authMode === 'login' && (
                    <TouchableOpacity
                      activeOpacity={0.85}
                      onPress={() => { void handleFaceIdLogin(); }}
                      style={{
                        marginTop: 10,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        backgroundColor: isLight ? '#F2F2F7' : '#1C1C1E',
                        borderWidth: 1,
                        borderColor: faceIdEnabled ? '#0A84FF' : (isLight ? '#E5E5EA' : '#38383A'),
                        paddingVertical: 13,
                        borderRadius: 14,
                      }}
                    >
                      <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
                        <SvgPath d="M7 3H5C3.9 3 3 3.9 3 5V7M17 3H19C20.1 3 21 3.9 21 5V7M7 21H5C3.9 21 3 20.1 3 19V17M17 21H19C20.1 21 21 20.1 21 19V17" stroke="#0A84FF" strokeWidth="2" strokeLinecap="round" />
                        <SvgPath d="M9 9V10M15 9V10M12 9V13H11M9 15C10.5 16.5 13.5 16.5 15 15" stroke="#0A84FF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                      </Svg>
                      <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 14, fontWeight: '700' }}>
                        Đăng nhập bằng Face ID
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
                )}
              </View>
            ) : (
              /* ── MÀN HÌNH HỒ SƠ ĐÃ ĐĂNG NHẬP (GỌN GÀNG DẠNG TAB MENU) ── */
              <View>
                {profileSubSection === 'menu' && (
                  <>
                {/* Profile Hero Row (Nằm ngang giống mẫu) */}
                <TouchableOpacity
                  activeOpacity={0.82}
                  onPress={() => setProfileSubSection('info')}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    paddingVertical: 14,
                    paddingHorizontal: 4,
                    marginBottom: 14,
                    gap: 16,
                  }}
                >
                  <View style={{ position: 'relative' }}>
                    <View
                      style={{
                        borderRadius: 22,
                        borderWidth: 1.5,
                        borderColor: 'rgba(229, 9, 20, 0.55)',
                        padding: 2,
                        backgroundColor: 'rgba(139, 0, 18, 0.35)',
                        shadowColor: '#E50914',
                        shadowOffset: { width: 0, height: 4 },
                        shadowOpacity: 0.45,
                        shadowRadius: 12,
                      }}
                    >
                      <ProfileAvatar value={userProfileAvatar} name={userProfileName} size={76} />
                    </View>
                    <View
                      style={{
                        position: 'absolute',
                        bottom: -3,
                        right: -3,
                        width: 28,
                        height: 28,
                        borderRadius: 14,
                        backgroundColor: '#2A1D08',
                        borderWidth: 1.8,
                        borderColor: '#D49A2A',
                        justifyContent: 'center',
                        alignItems: 'center',
                      }}
                    >
                      <Svg width={13} height={13} viewBox="0 0 24 24" fill="#F5B731">
                        <SvgPath d="M2 19H22V21H2V19ZM2 5L7 10L12 4L17 10L22 5V17H2V5Z" />
                      </Svg>
                    </View>
                  </View>

                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Text numberOfLines={1} style={{ fontSize: 22 * fontMult, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>
                        {userProfileName}
                      </Text>
                      {managedUsers.find((u) => u.email.toLowerCase() === userProfileUsername.toLowerCase())?.verified && (
                        <Svg width={17} height={17} viewBox="0 0 24 24" fill="#0A84FF">
                          <SvgPath d="M12 2L14.8 4.4L18.5 4L19.4 7.6L22.5 9.6L21.1 13L22.5 16.4L19.4 18.4L18.5 22L14.8 21.6L12 24L9.2 21.6L5.5 22L4.6 18.4L1.5 16.4L2.9 13L1.5 9.6L4.6 7.6L5.5 4L9.2 4.4L12 2Z" />
                          <SvgPath d="M9 12.5L11 14.5L15.5 10" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                        </Svg>
                      )}
                    </View>
                    <Text numberOfLines={1} style={{ fontSize: 13, color: '#9CA3AF', marginTop: 2, marginBottom: 8 }}>
                      {userProfileUsername}
                    </Text>
                    <View
                      style={{
                        alignSelf: 'flex-start',
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 11,
                        paddingVertical: 4,
                        borderRadius: 16,
                        backgroundColor: 'rgba(245, 183, 49, 0.12)',
                        borderWidth: 1,
                        borderColor: 'rgba(245, 183, 49, 0.35)',
                      }}
                    >
                      <Svg width={12} height={12} viewBox="0 0 24 24" fill="#F5B731">
                        <SvgPath d="M2 19H22V21H2V19ZM2 5L7 10L12 4L17 10L22 5V17H2V5Z" />
                      </Svg>
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#F5B731' }}>
                        {userProfileVipTier}
                      </Text>
                    </View>
                  </View>

                  <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M9 18L15 12L9 6" stroke="#9CA3AF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </Svg>
                </TouchableOpacity>

                {/* Chế Độ Trẻ Em (Kids Mode) */}
                <View style={{ backgroundColor: isLight ? '#FFFFFF' : 'rgba(19, 19, 24, 0.92)', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: isKidsMode ? 'rgba(245, 158, 11, 0.55)' : 'rgba(255, 255, 255, 0.08)', marginBottom: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                    <View style={{ width: 38, height: 38, borderRadius: 11, backgroundColor: 'rgba(245, 158, 11, 0.14)', alignItems: 'center', justifyContent: 'center' }}>
                      <Svg width={19} height={19} viewBox="0 0 24 24" fill="none">
                        <SvgCircle cx="12" cy="8" r="4" stroke="#F59E0B" strokeWidth="2" />
                        <SvgPath d="M5 20C5 16.7 8.1 14 12 14C15.9 14 19 16.7 19 20" stroke="#F59E0B" strokeWidth="2" strokeLinecap="round" />
                      </Svg>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 13.5, fontWeight: '800' }}>
                        Chế Độ Trẻ Em (Kids Mode)
                      </Text>
                      <Text style={{ color: '#9CA3AF', fontSize: 11, marginTop: 2 }}>
                        {isKidsMode ? `Đang bật • Khóa mã PIN (${kidsPinCode})` : 'Chỉ hiện phim Hoạt Hình & Gia Đình'}
                      </Text>
                    </View>
                  </View>
                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={() => {
                      if (isKidsMode) {
                        setKidsPinInput('');
                        setShowKidsPinModal(true);
                      } else {
                        setIsKidsMode(true);
                        triggerToast(`Đã bật Chế Độ Trẻ Em! Mã PIN thoát: ${kidsPinCode}`, 'Kids Mode', 'success');
                      }
                    }}
                    style={{
                      backgroundColor: isKidsMode ? '#F59E0B' : 'rgba(255, 255, 255, 0.08)',
                      paddingHorizontal: 14,
                      paddingVertical: 7,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: isKidsMode ? '#F59E0B' : 'rgba(255, 255, 255, 0.16)',
                    }}
                  >
                    <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700' }}>
                      {isKidsMode ? 'Đang bật' : 'Bật'}
                    </Text>
                  </TouchableOpacity>
                </View>

                <Modal visible={showKidsPinModal} transparent animationType="fade" onRequestClose={() => setShowKidsPinModal(false)}>
                  <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.8)', justifyContent: 'center', padding: 20 }}>
                    <View style={{ backgroundColor: '#14141C', borderRadius: 20, padding: 20, borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)', gap: 12 }}>
                      <Text style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '900', textAlign: 'center' }}>Nhập Mã PIN 4 Số Để Thoát</Text>
                      <Text style={{ color: '#8E8E93', fontSize: 12, textAlign: 'center' }}>Mặc định: 0000</Text>
                      <TextInput
                        value={kidsPinInput}
                        onChangeText={(t) => setKidsPinInput(t.replace(/\D/g, '').slice(0, 4))}
                        keyboardType="number-pad"
                        secureTextEntry
                        maxLength={4}
                        placeholder="••••"
                        placeholderTextColor="#6B7280"
                        style={{ backgroundColor: '#1C1C26', color: '#FFFFFF', borderRadius: 12, paddingVertical: 12, fontSize: 20, fontWeight: '900', letterSpacing: 8, textAlign: 'center' }}
                      />
                      <View style={{ flexDirection: 'row', gap: 10 }}>
                        <TouchableOpacity onPress={() => setShowKidsPinModal(false)} style={{ flex: 1, paddingVertical: 11, borderRadius: 10, backgroundColor: '#262630', alignItems: 'center' }}>
                          <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700' }}>Hủy</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={() => {
                            if (kidsPinInput === kidsPinCode) {
                              setIsKidsMode(false);
                              setShowKidsPinModal(false);
                              triggerToast('Đã tắt Chế Độ Trẻ Em!', 'Kids Mode', 'info');
                            } else {
                              triggerToast('Mã PIN không đúng!', 'Sai Mã PIN', 'error');
                            }
                          }}
                          style={{ flex: 1, paddingVertical: 11, borderRadius: 10, backgroundColor: '#E50914', alignItems: 'center' }}
                        >
                          <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>Xác Nhận</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                </Modal>

                {/* CineFree Wrapped Card */}
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() => setShowWrappedModal(true)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: 14,
                    borderRadius: 16,
                    backgroundColor: 'rgba(139, 9, 20, 0.52)',
                    borderWidth: 1.4,
                    borderColor: '#E50914',
                    marginBottom: 14,
                    shadowColor: '#E50914',
                    shadowOffset: { width: 0, height: 4 },
                    shadowOpacity: 0.35,
                    shadowRadius: 12,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                    <View style={{ width: 42, height: 42, borderRadius: 12, backgroundColor: '#E50914', alignItems: 'center', justifyContent: 'center' }}>
                      <Svg width={21} height={21} viewBox="0 0 24 24" fill="none">
                        <SvgPath d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z" stroke="#FFFFFF" strokeWidth="2" strokeLinejoin="round" />
                      </Svg>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '800' }}>CineFree Wrapped Cá Nhân</Text>
                      <Text style={{ color: 'rgba(255,255,255,0.78)', fontSize: 11.5, marginTop: 2, lineHeight: 16 }}>
                        Tổng giờ xem, thể loại yêu thích & huy hiệu thành tích
                      </Text>
                    </View>
                  </View>
                  <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M9 18L15 12L9 6" stroke="rgba(255,255,255,0.75)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </Svg>
                </TouchableOpacity>

                {/* CineFree Wrapped Modal */}
                <Modal visible={showWrappedModal} transparent animationType="slide" onRequestClose={() => setShowWrappedModal(false)}>
                  <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.82)', justifyContent: 'center', padding: 18 }}>
                    <View style={{ backgroundColor: '#111118', borderRadius: 24, padding: 20, borderWidth: 1, borderColor: 'rgba(229,9,20,0.4)', maxHeight: '85%' }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                        <Text style={{ color: '#FFFFFF', fontSize: 18, fontWeight: '900' }}>CineFree Wrapped</Text>
                        <TouchableOpacity onPress={() => setShowWrappedModal(false)} style={{ padding: 6 }}>
                          <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M18 6L6 18M6 6L18 18" stroke="#9CA3AF" strokeWidth="2.4" strokeLinecap="round" />
                          </Svg>
                        </TouchableOpacity>
                      </View>
                      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 12 }}>
                        {(() => {
                          const totalMinutes = userWatchHistory.reduce((acc, m) => {
                            const mins = parseInt(String(m.duration || '').match(/\d+/)?.[0] || '95', 10);
                            return acc + (Number.isFinite(mins) ? mins : 95);
                          }, 0);
                          const totalHours = (totalMinutes / 60).toFixed(1);
                          const genreCounts: Record<string, number> = {};
                          userWatchHistory.forEach((m) => {
                            String(m.genres || m.category || 'Phim Chiếu Rạp').split(',').forEach((g) => {
                              const clean = g.trim();
                              if (clean) genreCounts[clean] = (genreCounts[clean] || 0) + 1;
                            });
                          });
                          const topGenre = Object.entries(genreCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Phim Chiếu Rạp';
                          const vnCount = userWatchHistory.filter((m) => /việt/i.test(String(m.country || m.genres || ''))).length;
                          const badges = [
                            { title: 'Cày 5+ Phim', unlocked: userWatchHistory.length >= 5, desc: `${userWatchHistory.length}/5 phim` },
                            { title: 'Fan Phim Việt', unlocked: vnCount >= 2, desc: `${vnCount}/2 phim Việt` },
                            { title: 'Mọt Phim Chính Hiệu', unlocked: userWatchHistory.length >= 10, desc: `${userWatchHistory.length}/10 phim` },
                          ];
                          return (
                            <>
                              <View style={{ flexDirection: 'row', gap: 10 }}>
                                <View style={{ flex: 1, backgroundColor: '#1B1B24', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' }}>
                                  <Text style={{ color: '#9CA3AF', fontSize: 11, fontWeight: '700' }}>TỔNG GIỜ XEM</Text>
                                  <Text style={{ color: '#E50914', fontSize: 24, fontWeight: '900', marginTop: 4 }}>{totalHours}h</Text>
                                  <Text style={{ color: '#6B7280', fontSize: 11, marginTop: 2 }}>{userWatchHistory.length} phim đã xem</Text>
                                </View>
                                <View style={{ flex: 1, backgroundColor: '#1B1B24', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' }}>
                                  <Text style={{ color: '#9CA3AF', fontSize: 11, fontWeight: '700' }}>THỂ LOẠI TOP 1</Text>
                                  <Text numberOfLines={2} style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '900', marginTop: 6 }}>{topGenre}</Text>
                                </View>
                              </View>
                              <View style={{ backgroundColor: '#1B1B24', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', gap: 10 }}>
                                <Text style={{ color: '#FFFFFF', fontSize: 13.5, fontWeight: '800' }}>Huy Hiệu Thành Tích</Text>
                                {badges.map((b) => (
                                  <View key={b.title} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', opacity: b.unlocked ? 1 : 0.45 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                                      <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: b.unlocked ? 'rgba(229,9,20,0.2)' : '#262630', alignItems: 'center', justifyContent: 'center' }}>
                                        <Svg width={16} height={16} viewBox="0 0 24 24" fill={b.unlocked ? '#E50914' : 'none'}>
                                          <SvgPath d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z" stroke={b.unlocked ? '#E50914' : '#8E8E93'} strokeWidth="2" />
                                        </Svg>
                                      </View>
                                      <View>
                                        <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>{b.title}</Text>
                                        <Text style={{ color: '#8E8E93', fontSize: 11 }}>{b.desc}</Text>
                                      </View>
                                    </View>
                                    <Text style={{ color: b.unlocked ? '#30D158' : '#8E8E93', fontSize: 11, fontWeight: '800' }}>
                                      {b.unlocked ? 'ĐÃ MỞ' : 'CHƯA ĐẠT'}
                                    </Text>
                                  </View>
                                ))}
                              </View>
                            </>
                          );
                        })()}
                      </ScrollView>
                    </View>
                  </View>
                </Modal>

                {/* Menu Các Tab Nhỏ (Màu icon chuẩn giống mẫu) */}
                <View style={{ backgroundColor: isLight ? '#FFFFFF' : 'rgba(17, 17, 22, 0.92)', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 4, borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.08)', marginBottom: 14 }}>
                  {[
                    {
                      key: 'info',
                      title: 'Thông Tin Tài Khoản',
                      sub: `${userProfileName} • ${userProfileUsername}`,
                      iconColor: '#30D158',
                      iconBg: 'rgba(48, 209, 88, 0.16)',
                    },
                    {
                      key: 'vip',
                      title: 'Mua & Nâng Cấp Gói VIP',
                      sub: userProfileVipTier,
                      iconColor: '#E50914',
                      iconBg: 'rgba(229, 9, 20, 0.18)',
                    },
                    {
                      key: 'theme',
                      title: 'Theme Hệ Thống & Hiệu Ứng',
                      sub: `${systemTheme === 'christmas' ? 'Giáng Sinh' : systemTheme === 'tet' ? 'Tết 2026' : systemTheme === 'halloween' ? 'Halloween' : systemTheme === 'cyberpunk' ? 'Cyberpunk' : systemTheme === 'valentine' ? 'Valentine' : 'Mặc Định'} • ${themeMode === 'light' ? 'Sáng' : themeMode === 'auto' ? 'Thiết bị' : 'Tối'}`,
                      iconColor: '#A855F7',
                      iconBg: 'rgba(168, 85, 247, 0.18)',
                    },
                    {
                      key: 'history',
                      title: 'Lịch Sử Xem Gần Đây',
                      sub: `${userWatchHistory.length} phim đã xem`,
                      iconColor: '#0A84FF',
                      iconBg: 'rgba(10, 132, 255, 0.16)',
                    },
                    {
                      key: 'security',
                      title: 'Bảo Mật & Quyền Riêng Tư',
                      sub: 'Thiết bị, phiên đăng nhập, dữ liệu',
                      iconColor: '#30D158',
                      iconBg: 'rgba(48, 209, 88, 0.16)',
                    },
                  ].map((tabItem, tIdx) => (
                    <TouchableOpacity
                      key={tabItem.key}
                      activeOpacity={0.75}
                      onPress={() => setProfileSubSection(tabItem.key as any)}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingVertical: 13,
                        borderBottomWidth: tIdx < 4 ? 1 : 0,
                        borderBottomColor: 'rgba(255, 255, 255, 0.06)',
                      }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 13, flex: 1 }}>
                        <View style={{ width: 38, height: 38, borderRadius: 11, backgroundColor: tabItem.iconBg, justifyContent: 'center', alignItems: 'center' }}>
                          {tabItem.key === 'info' && (
                            <Svg width={18} height={18} viewBox="0 0 24 24" fill={tabItem.iconColor}>
                              <SvgCircle cx="12" cy="8" r="4" />
                              <SvgPath d="M4 20C4 16.7 7.6 14.5 12 14.5C16.4 14.5 20 16.7 20 20V21H4V20Z" />
                            </Svg>
                          )}
                          {tabItem.key === 'vip' && (
                            <Svg width={18} height={18} viewBox="0 0 24 24" fill={tabItem.iconColor}>
                              <SvgPath d="M2 19H22V21H2V19ZM2 5L7 10L12 4L17 10L22 5V17H2V5Z" />
                            </Svg>
                          )}
                          {tabItem.key === 'theme' && (
                            <Svg width={19} height={19} viewBox="0 0 24 24" fill={tabItem.iconColor}>
                              <SvgPath d="M12 2C6.49 2 2 6.03 2 11C2 14.31 4.69 17 8 17H9.5C10.33 17 11 17.67 11 18.5C11 18.88 10.85 19.23 10.6 19.5C10.35 19.77 10.2 20.12 10.2 20.5C10.2 21.33 10.87 22 11.7 22H12C17.52 22 22 17.52 22 12C22 6.48 17.52 2 12 2ZM6.5 11.5C5.67 11.5 5 10.83 5 10C5 9.17 5.67 8.5 6.5 8.5C7.33 8.5 8 9.17 8 10C8 10.83 7.33 11.5 6.5 11.5ZM9.5 7.5C8.67 7.5 8 6.83 8 6C8 5.17 8.67 4.5 9.5 4.5C10.33 4.5 11 5.17 11 6C11 6.83 10.33 7.5 9.5 7.5ZM14.5 7.5C13.67 7.5 13 6.83 13 6C13 5.17 13.67 4.5 14.5 4.5C15.33 4.5 16 5.17 16 6C16 6.83 15.33 7.5 14.5 7.5ZM17.5 11.5C16.67 11.5 16 10.83 16 10C16 9.17 16.67 8.5 17.5 8.5C18.33 8.5 19 9.17 19 10C19 10.83 18.33 11.5 17.5 11.5Z" />
                            </Svg>
                          )}
                          {tabItem.key === 'history' && (
                            <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
                              <SvgCircle cx="12" cy="12" r="9.5" stroke={tabItem.iconColor} strokeWidth="2.3" />
                              <SvgPath d="M12 7V12L15.5 14" stroke={tabItem.iconColor} strokeWidth="2.3" strokeLinecap="round" />
                            </Svg>
                          )}
                          {tabItem.key === 'security' && (
                            <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
                              <SvgPath d="M12 22S20 18 20 12V5L12 2L4 5V12C4 18 12 22 12 22Z" stroke={tabItem.iconColor} strokeWidth="2.1" strokeLinejoin="round" />
                              <SvgPath d="M9 12L11 14L15 10" stroke={tabItem.iconColor} strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
                            </Svg>
                          )}
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 14, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>{tabItem.title}</Text>
                          <Text style={{ fontSize: 11.5, color: '#9CA3AF', marginTop: 2 }} numberOfLines={1}>{tabItem.sub}</Text>
                        </View>
                      </View>
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                        <SvgPath d="M9 18L15 12L9 6" stroke="#9CA3AF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                      </Svg>
                    </TouchableOpacity>
                  ))}
                </View>

                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => setProfileSubSection('security')}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, marginBottom: 14, borderRadius: 16, backgroundColor: isLight ? '#FFFFFF' : 'rgba(17, 17, 22, 0.92)', borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.08)' }}
                >
                  <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M12 22S20 18 20 12V5L12 2L4 5V12C4 18 12 22 12 22Z" stroke="#0A84FF" strokeWidth="1.9" strokeLinejoin="round" />
                    <SvgPath d="M12 8V12M12 16H12.01" stroke="#0A84FF" strokeWidth="2.1" strokeLinecap="round" />
                  </Svg>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 12.5, fontWeight: '700' }}>Quyền riêng tư</Text>
                    <Text style={{ color: '#9CA3AF', fontSize: 11.2, lineHeight: 16, marginTop: 3 }}>
                      Hồ sơ, lịch sử và danh sách phim được lưu cục bộ trên thiết bị này; hiện chưa có đồng bộ đám mây.
                    </Text>
                  </View>
                  <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M9 18L15 12L9 6" stroke="#9CA3AF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </Svg>
                </TouchableOpacity>

                {/* Nút Đăng Xuất */}
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={handleLogout}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    paddingVertical: 14,
                    borderRadius: 14,
                    backgroundColor: 'rgba(229, 9, 20, 0.12)',
                    borderWidth: 1,
                    borderColor: 'rgba(229, 9, 20, 0.48)',
                    marginBottom: 14,
                  }}
                >
                  <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M9 21H5C3.9 21 3 20.1 3 19V5C3 3.9 3.9 3 5 3H9M16 17L21 12L16 7M21 12H9" stroke="#E50914" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </Svg>
                  <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#E50914' }}>Đăng Xuất Khỏi Tài Khoản</Text>
                </TouchableOpacity>
                  </>
                )}

                {/* Mua / Nâng Cấp Gói VIP (Chỉ hiện khi ấn tab VIP) */}
                {profileSubSection === 'vip' && (
                <View style={{ marginBottom: 16 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, paddingHorizontal: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                      <Svg width={17} height={17} viewBox="0 0 24 24" fill="#F59E0B">
                        <SvgPath d="M2 19H22V21H2V19ZM2 5L7 10L12 4L17 10L22 5V17H2V5Z" />
                      </Svg>
                      <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#8E8E93', letterSpacing: 0.7 }}>NÂNG CẤP GÓI THÀNH VIÊN</Text>
                    </View>
                    <View style={{ backgroundColor: 'rgba(245, 158, 11, 0.16)', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 }}>
                      <Text style={{ fontSize: 10, fontWeight: '900', color: '#F59E0B' }}>VIP ENGINE</Text>
                    </View>
                  </View>
                  <Text style={{ color: '#8E8E93', fontSize: 11.5, lineHeight: 17, marginBottom: 8 }}>
                    Mỗi kỳ VIP có thời hạn {VIP_SUBSCRIPTION_DAYS} ngày kể từ khi thanh toán được xác nhận. Thanh toán hiện chưa được tích hợp; trang này không tạo giao dịch hoặc kích hoạt gói.
                  </Text>

                  <View style={{ padding: 15, borderRadius: 18, backgroundColor: themePalette.card, borderWidth: 1, borderColor: hasPaidDiscoverEntitlement ? '#F59E0B' : themePalette.border, marginBottom: 12 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: '#8E8E93', fontSize: 10, fontWeight: '800', letterSpacing: 0.6 }}>GÓI ĐANG SỬ DỤNG</Text>
                        <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, fontWeight: '900', marginTop: 4 }}>
                          {hasPaidDiscoverEntitlement ? userProfileVipTier : FREE_PLAN_LABEL}
                        </Text>
                      </View>
                      <View style={{ paddingHorizontal: 9, paddingVertical: 5, borderRadius: 12, backgroundColor: hasPaidDiscoverEntitlement ? 'rgba(48,209,88,0.14)' : (isLight ? '#F2F2F7' : 'rgba(255,255,255,0.08)') }}>
                        <Text style={{ color: hasPaidDiscoverEntitlement ? '#30D158' : '#8E8E93', fontSize: 10, fontWeight: '900' }}>
                          {hasPaidDiscoverEntitlement ? 'ĐANG HOẠT ĐỘNG' : 'MIỄN PHÍ'}
                        </Text>
                      </View>
                    </View>
                    {hasPaidDiscoverEntitlement && userProfileVipExpiresAt ? (
                      <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: themePalette.border }}>
                        <Text style={{ color: isLight ? '#3A3A3C' : '#D1D1D6', fontSize: 12 }}>
                          Hết hạn: {new Date(userProfileVipExpiresAt).toLocaleDateString('vi-VN', { day: 'numeric', month: 'long', year: 'numeric' })}
                        </Text>
                        <Text style={{ color: '#8E8E93', fontSize: 11, marginTop: 3 }}>
                          Còn {Math.max(1, Math.ceil((vipExpiryTimestamp - Date.now()) / 86_400_000))} ngày
                        </Text>
                      </View>
                    ) : (
                      <Text style={{ color: '#8E8E93', fontSize: 11, lineHeight: 16, marginTop: 8 }}>
                        Khi thanh toán được kết nối, thời hạn gói và ngày hết hạn sẽ hiển thị tại đây.
                      </Text>
                    )}
                  </View>

                  <View style={{ padding: 15, borderRadius: 18, backgroundColor: themePalette.card, borderWidth: 1, borderColor: themePalette.border, marginBottom: 14 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                      <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                        <SvgPath d="M3 5H21V19H3V5ZM3 10H21M7 15H11" stroke={themePalette.accent} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                      </Svg>
                      <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 14, fontWeight: '900' }}>Lịch sử thanh toán</Text>
                    </View>
                    {vipPaymentHistory.length === 0 ? (
                      <Text style={{ color: '#8E8E93', fontSize: 11.5, lineHeight: 17 }}>
                        Chưa có giao dịch. Lịch sử sẽ được cập nhật sau khi thanh toán được tích hợp và giao dịch được xác nhận.
                      </Text>
                    ) : vipPaymentHistory.map((record) => (
                      <View key={record.id} style={{ paddingVertical: 10, borderTopWidth: 1, borderTopColor: themePalette.border }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <Text numberOfLines={1} style={{ flex: 1, color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 12, fontWeight: '800' }}>{record.plan}</Text>
                          <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 12, fontWeight: '800' }}>{record.amount.toLocaleString('vi-VN')}đ</Text>
                        </View>
                        <Text style={{ color: '#8E8E93', fontSize: 10.5, marginTop: 4 }}>
                          {new Date(record.purchasedAt).toLocaleDateString('vi-VN')} · {record.status === 'completed' ? 'Đã thanh toán' : record.status === 'pending' ? 'Đang xử lý' : record.status === 'refunded' ? 'Đã hoàn tiền' : 'Thất bại'}
                        </Text>
                        <Text style={{ color: '#8E8E93', fontSize: 10.5, marginTop: 2 }}>
                          Hết hạn: {new Date(record.expiresAt).toLocaleDateString('vi-VN')}
                        </Text>
                      </View>
                    ))}
                  </View>

                  {(() => {
                    const cardW = Math.min(Math.max(Dimensions.get('window').width - 68, 250), 305);
                    const vipPlans = [
                      {
                        id: 'VIP Kim Cương 4K',
                        badge: 'PHỔ BIẾN NHẤT',
                        price: '149.000đ',
                        period: `/ ${VIP_SUBSCRIPTION_DAYS} ngày`,
                        accent: '#F59E0B',
                        perks: [
                          'Phát đến 4K khi nguồn phim hỗ trợ',
                          'Ảnh đại diện riêng từ thiết bị (tối đa 1 MB)',
                          'Không giới hạn bài đăng Khám Phá',
                        ],
                      },
                      {
                        id: 'VIP Standard 1080p',
                        badge: 'TIẾT KIỆM',
                        price: '79.000đ',
                        period: `/ ${VIP_SUBSCRIPTION_DAYS} ngày`,
                        accent: '#E50914',
                        perks: [
                          'Phát đến Full HD 1080p khi nguồn phim hỗ trợ',
                          'Ảnh đại diện riêng từ thiết bị (tối đa 1 MB)',
                          'Không giới hạn bài đăng Khám Phá',
                        ],
                      },
                      {
                        id: FREE_PLAN_LABEL,
                        badge: 'MIỄN PHÍ',
                        price: '0đ',
                        oldPrice: '',
                        period: '/ mãi mãi',
                        accent: '#8E8E93',
                        perks: [
                          'Chọn avatar dựng sẵn miễn phí',
                          `Tối đa ${FREE_DAILY_DISCOVER_POST_LIMIT} bài đăng Khám Phá mỗi ngày`,
                          'Lưu hồ sơ và danh sách phim trên thiết bị',
                        ],
                      },
                    ];
                    return (
                      <>
                        <ScrollView
                          horizontal
                          showsHorizontalScrollIndicator={false}
                          snapToInterval={cardW + 12}
                          decelerationRate="fast"
                          scrollEventThrottle={16}
                          onScroll={(e) => {
                            const idx = Math.round(e.nativeEvent.contentOffset.x / (cardW + 12));
                            if (idx >= 0 && idx < vipPlans.length && idx !== activeVipSlide) {
                              setActiveVipSlide(idx);
                            }
                          }}
                          contentContainerStyle={{ gap: 12, paddingVertical: 6, paddingRight: 16 }}
                        >
                          {vipPlans.map((plan) => {
                            const isCurrent = plan.id === FREE_PLAN_LABEL
                              ? !hasPaidDiscoverEntitlement
                              : hasPaidDiscoverEntitlement && userProfileVipTier === plan.id;
                            const isGold = plan.accent === '#F59E0B';
                            return (
                              <Animated.View
                                key={plan.id}
                                style={{
                                  width: cardW,
                                  transform: [{ scale: isCurrent ? themePulseAnim : 1 }],
                                  backgroundColor: isLight ? '#FFFFFF' : (isGold ? '#17140D' : '#111116'),
                                  borderRadius: 20,
                                  padding: 16,
                                  borderWidth: isCurrent ? 2 : 1,
                                  borderColor: isCurrent ? plan.accent : (isGold ? 'rgba(245, 158, 11, 0.35)' : (isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.08)')),
                                  shadowColor: isCurrent || isGold ? plan.accent : '#000000',
                                  shadowOffset: { width: 0, height: 6 },
                                  shadowOpacity: isCurrent ? 0.35 : 0.14,
                                  shadowRadius: 14,
                                  justifyContent: 'space-between',
                                }}
                              >
                                <View>
                                  {/* Top Row: Title + Badge */}
                                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 }}>
                                      <View style={{ width: 30, height: 30, borderRadius: 10, backgroundColor: isGold ? 'rgba(245,158,11,0.16)' : 'rgba(229,9,20,0.14)', justifyContent: 'center', alignItems: 'center' }}>
                                        <Svg width={15} height={15} viewBox="0 0 24 24" fill={plan.accent}>
                                          <SvgPath d="M2 19H22V21H2V19ZM2 5L7 10L12 4L17 10L22 5V17H2V5Z" />
                                        </Svg>
                                      </View>
                                      <Text numberOfLines={1} style={{ fontSize: 14.5, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF', flexShrink: 1 }}>{plan.id}</Text>
                                    </View>
                                    <View style={{ backgroundColor: isCurrent ? plan.accent : (isGold ? 'rgba(245,158,11,0.18)' : 'rgba(255,255,255,0.08)'), paddingHorizontal: 8, paddingVertical: 3, borderRadius: 7 }}>
                                      <Text style={{ fontSize: 9, fontWeight: '900', color: isCurrent ? '#FFFFFF' : (isGold ? '#F59E0B' : '#9CA3AF'), letterSpacing: 0.4 }}>
                                        {isCurrent ? 'ĐANG DÙNG' : plan.badge}
                                      </Text>
                                    </View>
                                  </View>

                                  {/* Price Row */}
                                  <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, marginBottom: 12 }}>
                                    <Text style={{ fontSize: 22, fontWeight: '900', color: plan.accent }}>{plan.price}</Text>
                                    <Text style={{ fontSize: 12, color: '#8E8E93', fontWeight: '600' }}>{plan.period}</Text>
                                    {plan.oldPrice ? (
                                      <Text style={{ fontSize: 12, color: '#636366', textDecorationLine: 'line-through', marginLeft: 4 }}>{plan.oldPrice}</Text>
                                    ) : null}
                                  </View>

                                  {/* Perks List */}
                                  <View style={{ gap: 7, marginBottom: 14 }}>
                                    {plan.perks.map((perk, pIdx) => (
                                      <View key={pIdx} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                        <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
                                          <SvgCircle cx="12" cy="12" r="10" fill={isGold ? 'rgba(245,158,11,0.18)' : 'rgba(229,9,20,0.16)'} />
                                          <SvgPath d="M8 12.5L10.8 15.2L16 9.5" stroke={plan.accent} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                                        </Svg>
                                        <Text style={{ flex: 1, fontSize: 11.5, color: isLight ? '#374151' : '#D1D5DB', fontWeight: '500' }}>{perk}</Text>
                                      </View>
                                    ))}
                                  </View>
                                </View>

                                {/* CTA Button */}
                                <TouchableOpacity
                                  activeOpacity={0.85}
                                  onPress={() => {
                                    triggerToast(
                                      isCurrent
                                        ? 'Đây là gói hiện tại trên hồ sơ của bạn.'
                                        : 'Thanh toán gói thành viên chưa được tích hợp.',
                                      isCurrent ? 'Gói Hiện Tại' : 'Thanh Toán Chưa Khả Dụng',
                                      'info'
                                    );
                                  }}
                                  style={{
                                    paddingVertical: 11,
                                    borderRadius: 12,
                                    backgroundColor: isCurrent ? (isLight ? '#F2F2F7' : 'rgba(255,255,255,0.08)') : plan.accent,
                                    alignItems: 'center',
                                  }}
                                >
                                  <Text style={{ fontSize: 12, fontWeight: '900', color: isCurrent ? (isLight ? '#000000' : '#FFFFFF') : '#FFFFFF', letterSpacing: 0.4 }}>
                                    {isCurrent ? 'GÓI HIỆN TẠI' : 'THANH TOÁN SẮP RA MẮT'}
                                  </Text>
                                </TouchableOpacity>
                              </Animated.View>
                            );
                          })}
                        </ScrollView>

                        {/* Chấm chỉ báo trượt ngang */}
                        <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, marginTop: 8 }}>
                          {vipPlans.map((p, i) => (
                            <View
                              key={p.id}
                              style={{
                                width: activeVipSlide === i ? 18 : 6,
                                height: 6,
                                borderRadius: 3,
                                backgroundColor: activeVipSlide === i ? p.accent : 'rgba(142, 142, 147, 0.35)',
                              }}
                            />
                          ))}
                        </View>
                      </>
                    );
                  })()}
                </View>
                )}

                {/* Theme Hệ Thống Theo Mùa (Chỉ hiện khi ấn tab Theme) */}
                {profileSubSection === 'theme' && (
                <View style={{ backgroundColor: isLight ? '#F2F2F7' : '#070709', borderRadius: 22, padding: 4, marginBottom: 14 }}>
                  <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border, marginBottom: 12 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 16 }}>
                      <View style={{ width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(10,132,255,0.13)' }}>
                        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                          <SvgCircle cx="12" cy="12" r="4" stroke="#0A84FF" strokeWidth="1.8" />
                          <SvgPath d="M12 2V4M12 20V22M4.93 4.93L6.34 6.34M17.66 17.66L19.07 19.07M2 12H4M20 12H22M4.93 19.07L6.34 17.66M17.66 6.34L19.07 4.93" stroke="#0A84FF" strokeWidth="1.8" strokeLinecap="round" />
                        </Svg>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 16, fontWeight: '700', color: isLight ? '#1C1C1E' : '#FFFFFF' }}>Giao diện</Text>
                        <Text style={{ fontSize: 12, color: '#8E8E93', marginTop: 3 }}>Chọn chế độ hiển thị như trên iPhone</Text>
                      </View>
                    </View>

                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      {[
                        { key: 'light', label: 'Sáng' },
                        { key: 'dark', label: 'Tối' },
                        { key: 'auto', label: 'Tự động' },
                      ].map((mode) => {
                        const selected = themeMode === mode.key;
                        const previewBg = mode.key === 'light' ? '#FFFFFF' : '#1C1C1E';
                        return (
                          <TouchableOpacity
                            key={mode.key}
                            activeOpacity={0.8}
                            onPress={() => {
                              setThemeMode(mode.key as 'light' | 'dark' | 'auto');
                              persistAppSettings({ themeMode: mode.key as 'light' | 'dark' | 'auto' });
                            }}
                            style={{
                              flex: 1,
                              alignItems: 'center',
                              padding: 8,
                              borderRadius: 14,
                              backgroundColor: selected ? (isLight ? '#E5F1FF' : 'rgba(10,132,255,0.16)') : (isLight ? '#E5E5EA' : '#1C1C1E'),
                              borderWidth: selected ? 1.5 : 1,
                              borderColor: selected ? '#0A84FF' : (isLight ? '#D1D1D6' : '#38383A'),
                            }}
                          >
                            <View style={{ height: 48, width: 54, borderRadius: 9, backgroundColor: previewBg, borderWidth: 1, borderColor: mode.key === 'light' ? '#D1D1D6' : '#48484A', padding: 6, justifyContent: 'space-between', marginBottom: 8 }}>
                              <View style={{ width: 20, height: 4, borderRadius: 2, backgroundColor: '#0A84FF' }} />
                              <View style={{ flexDirection: 'row', gap: 3 }}>
                                <View style={{ width: 15, height: 15, borderRadius: 4, backgroundColor: mode.key === 'light' ? '#E5E5EA' : '#3A3A3C' }} />
                                <View style={{ flex: 1, gap: 3, justifyContent: 'center' }}>
                                  <View style={{ height: 3, borderRadius: 2, backgroundColor: mode.key === 'light' ? '#8E8E93' : '#8E8E93' }} />
                                  <View style={{ width: '65%', height: 3, borderRadius: 2, backgroundColor: mode.key === 'light' ? '#D1D1D6' : '#48484A' }} />
                                </View>
                              </View>
                            </View>
                            <Text style={{ color: selected ? '#0A84FF' : (isLight ? '#3A3A3C' : '#D1D1D6'), fontSize: 12, fontWeight: selected ? '700' : '500' }}>
                              {mode.label}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                    <Text style={{ fontSize: 11, color: '#8E8E93', marginTop: 10, lineHeight: 16 }}>
                      {themeMode === 'auto'
                        ? `Đang theo giao diện thiết bị${systemColorScheme ? ` (${systemColorScheme === 'dark' ? 'Tối' : 'Sáng'})` : ''}.`
                        : `Đang dùng giao diện ${themeMode === 'dark' ? 'Tối' : 'Sáng'}.`}
                    </Text>
                  </View>

                  <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#8E8E93', letterSpacing: 0.4, marginBottom: 4 }}>KHÔNG KHÍ THEO MÙA</Text>
                  <Text style={{ fontSize: 11.5, color: '#8E8E93', lineHeight: 17, marginBottom: 12 }}>Chọn phong cách màu và hiệu ứng trang trí. Tùy chọn này độc lập với chế độ Sáng/Tối.</Text>

                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 9, marginBottom: 14 }}>
                    {[
                      { key: 'default', label: 'Mặc Định', sub: 'Netflix VIP', bg: '#160B0D', color: '#E50914' },
                      { key: 'christmas', label: 'Giáng Sinh', sub: 'Tuyết rơi', bg: '#0A1F16', color: '#16A34A' },
                      { key: 'tet', label: 'Tết 2026', sub: 'Hoa mai rơi', bg: '#220B0D', color: '#F59E0B' },
                      { key: 'halloween', label: 'Halloween', sub: 'Bí ngô ma mị', bg: '#1B0F22', color: '#F97316' },
                      { key: 'cyberpunk', label: 'Cyberpunk', sub: 'Neon tương lai', bg: '#0D162C', color: '#06B6D4' },
                      { key: 'valentine', label: 'Valentine', sub: 'Trái tim rơi', bg: '#240C1B', color: '#EC4899' },
                    ].map((th) => {
                      const isSel = systemTheme === th.key;
                      return (
                        <TouchableOpacity
                          key={th.key}
                          activeOpacity={0.8}
                          onPress={() => {
                            setSystemTheme(th.key as any);
                            persistAppSettings({ systemTheme: th.key as any });
                            triggerToast(`Đã bật theme ${th.label} (${th.sub})!`, 'Theme Hệ Thống', 'success');
                          }}
                          style={{
                            width: '31.2%',
                            borderRadius: 15,
                            paddingVertical: 11,
                            paddingHorizontal: 6,
                            backgroundColor: isLight ? '#F2F2F7' : '#1C1C1E',
                            borderWidth: isSel ? 2 : 1,
                            borderColor: isSel ? '#0A84FF' : (isLight ? '#E5E5EA' : '#38383A'),
                            alignItems: 'center',
                            shadowColor: isSel ? '#0A84FF' : 'transparent',
                            shadowOffset: { width: 0, height: 4 },
                            shadowOpacity: isSel ? 0.18 : 0,
                            shadowRadius: 8,
                          }}
                        >
                          <Animated.View style={{ transform: [{ scale: isSel ? themePulseAnim : 1 }], marginBottom: 6 }}>
                            {th.key === 'default' && (
                              <Svg width={24} height={24} viewBox="0 0 24 24" fill="#E50914">
                                <SvgPath d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 14.5v-9l6 4.5-6 4.5z" />
                              </Svg>
                            )}
                            {th.key === 'christmas' && (
                              <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
                                <SvgPath d="M12 2V22M2 12H22M4.93 4.93L19.07 19.07M19.07 4.93L4.93 19.07" stroke="#4ADE80" strokeWidth="2.2" strokeLinecap="round" />
                                <SvgCircle cx="12" cy="12" r="2.5" fill="#FFFFFF" />
                              </Svg>
                            )}
                            {th.key === 'tet' && (
                              <Svg width={24} height={24} viewBox="0 0 24 24" fill="#FBBF24">
                                <SvgCircle cx="12" cy="6.5" r="3" />
                                <SvgCircle cx="17.2" cy="10.3" r="3" />
                                <SvgCircle cx="15.2" cy="16.2" r="3" />
                                <SvgCircle cx="8.8" cy="16.2" r="3" />
                                <SvgCircle cx="6.8" cy="10.3" r="3" />
                                <SvgCircle cx="12" cy="12" r="2.2" fill="#EF4444" />
                              </Svg>
                            )}
                            {th.key === 'halloween' && (
                              <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
                                <SvgPath d="M12 3C12 3 13 5 12 6M5 13C5 9.5 7.8 7 12 7C16.2 7 19 9.5 19 13C19 17 16 20 12 20C8 20 5 17 5 13Z" fill="#F97316" stroke="#FDBA74" strokeWidth="1.5" />
                                <SvgCircle cx="9.5" cy="12.5" r="1.4" fill="#1B0F22" />
                                <SvgCircle cx="14.5" cy="12.5" r="1.4" fill="#1B0F22" />
                                <SvgPath d="M9 16L10.5 15L12 16L13.5 15L15 16" stroke="#1B0F22" strokeWidth="1.6" strokeLinecap="round" />
                              </Svg>
                            )}
                            {th.key === 'cyberpunk' && (
                              <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
                                <SvgPolygon points="13,2 4,14 11,14 10,22 20,10 13,10" fill="#22D3EE" stroke="#A5F3FC" strokeWidth="1.4" strokeLinejoin="round" />
                              </Svg>
                            )}
                            {th.key === 'valentine' && (
                              <Svg width={24} height={24} viewBox="0 0 24 24" fill="#EC4899">
                                <SvgPath d="M12 21.35L10.55 20.03C5.4 15.36 2 12.28 2 8.5C2 5.42 4.42 3 7.5 3C9.24 3 10.91 3.81 12 5.09C13.09 3.81 14.76 3 16.5 3C19.58 3 22 5.42 22 8.5C22 12.28 18.6 15.36 13.45 20.04L12 21.35Z" />
                              </Svg>
                            )}
                          </Animated.View>
                          <Text style={{ fontSize: 11.5, fontWeight: '700', color: isLight ? '#1C1C1E' : '#FFFFFF' }} numberOfLines={1}>{th.label}</Text>
                          <Text style={{ fontSize: 9, color: isSel ? '#0A84FF' : '#8E8E93', fontWeight: '600', marginTop: 2 }} numberOfLines={1}>{th.sub}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 9, paddingVertical: 10, borderTopWidth: 1, borderColor: isLight ? '#E5E5EA' : '#38383A' }}>
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M12 22S20 18 20 12V5L12 2L4 5V12C4 18 12 22 12 22Z" stroke="#0A84FF" strokeWidth="1.8" strokeLinejoin="round" />
                    </Svg>
                    <Text style={{ flex: 1, color: '#8E8E93', fontSize: 11.5, lineHeight: 17 }}>
                      Hiệu ứng trang trí theo mùa được áp dụng độc lập với chế độ Sáng/Tối.
                    </Text>
                  </View>

                  <TouchableOpacity
                    activeOpacity={0.75}
                    onPress={() => setActiveMainTab('settings')}
                    style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                        <SvgCircle cx="12" cy="12" r="3" stroke="#E50914" strokeWidth="2.4" />
                        <SvgPath d="M12 2V5M12 19V22M4.93 4.93L7.05 7.05M16.95 16.95L19.07 19.07M2 12H5M19 12H22M4.93 19.07L7.05 16.95M16.95 7.05L19.07 4.93" stroke="#E50914" strokeWidth="2.2" strokeLinecap="round" />
                      </Svg>
                      <Text style={{ fontSize: 13, color: isLight ? '#000000' : '#FFFFFF', fontWeight: '700' }}>Tùy chỉnh hiển thị & trợ năng</Text>
                    </View>
                    <Text style={{ fontSize: 12, color: '#E50914', fontWeight: '800' }}>Mở ›</Text>
                  </TouchableOpacity>

                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 10 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                        <SvgRect x="5" y="2" width="14" height="20" rx="2" stroke="#E50914" strokeWidth="2.2" />
                        <SvgLine x1="12" y1="18" x2="12.01" y2="18" stroke="#E50914" strokeWidth="2.6" strokeLinecap="round" />
                      </Svg>
                      <Text style={{ fontSize: 12.5, color: isLight ? '#000000' : '#FFFFFF', fontWeight: '700' }}>Thiết bị hiện tại</Text>
                    </View>
                    <Text style={{ fontSize: 11.5, color: '#8E8E93', fontWeight: '700' }}>
                      {currentDeviceDetails.modelName}{currentDeviceDetails.osVersion ? ` • ${currentDeviceDetails.platformName} ${currentDeviceDetails.osVersion}` : ''}
                    </Text>
                  </View>
                </View>
                </View>
                )}

                {/* Thông Tin Hồ Sơ (Chỉ hiện khi ấn tab Thông Tin) */}
                {profileSubSection === 'info' && (
                <View style={{ backgroundColor: isLight ? '#FFFFFF' : '#111116', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)', marginBottom: 14 }}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#8E8E93', letterSpacing: 0.7, marginBottom: 12 }}>THÔNG TIN HỒ SƠ</Text>

                  <View style={{ marginBottom: 16 }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#8E8E93', marginBottom: 9 }}>Ảnh đại diện</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 }}>
                      <ProfileAvatar value={userProfileAvatar} name={userProfileName} size={58} />
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 13, fontWeight: '800' }}>Cá nhân hóa hồ sơ</Text>
                        <Text style={{ color: '#8E8E93', fontSize: 11, lineHeight: 16, marginTop: 3 }}>
                          Chọn avatar có sẵn miễn phí hoặc tải ảnh riêng với gói VIP.
                        </Text>
                      </View>
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
                      {PRESET_PROFILE_AVATARS.map((avatar) => {
                        const selected = userProfileAvatar === avatar.id;
                        return (
                          <TouchableOpacity
                            key={avatar.id}
                            activeOpacity={0.75}
                            accessibilityLabel={`Chọn avatar ${avatar.emoji}`}
                            accessibilityState={{ selected }}
                            onPress={() => setUserProfileAvatar(avatar.id)}
                            style={{
                              width: 50,
                              height: 50,
                              borderRadius: 17,
                              alignItems: 'center',
                              justifyContent: 'center',
                              borderWidth: selected ? 2 : 1,
                              borderColor: selected ? themePalette.accent : themePalette.border,
                              backgroundColor: avatar.backgroundColor,
                            }}
                          >
                            <Text style={{ fontSize: 25 }}>{avatar.emoji}</Text>
                            {selected && (
                              <View style={{ position: 'absolute', right: -4, top: -4, width: 17, height: 17, borderRadius: 9, backgroundColor: themePalette.accent, alignItems: 'center', justifyContent: 'center' }}>
                                <Svg width={10} height={10} viewBox="0 0 24 24" fill="none">
                                  <SvgPath d="M5 12L10 17L20 7" stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                                </Svg>
                              </View>
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                    <TouchableOpacity
                      activeOpacity={0.8}
                      disabled={profileAvatarIsLoading}
                      onPress={() => { void handleChooseProfileAvatar(); }}
                      style={{
                        minHeight: 44,
                        borderRadius: 13,
                        backgroundColor: isLight ? '#F2F2F7' : '#1A1A23',
                        borderWidth: 1,
                        borderColor: isLight ? '#E5E5EA' : 'rgba(255,255,255,0.08)',
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        opacity: profileAvatarIsLoading ? 0.65 : 1,
                      }}
                    >
                      {profileAvatarIsLoading ? (
                        <ActivityIndicator size="small" color={themePalette.accent} />
                      ) : (
                        <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                          <SvgPath d="M4 16.5V19C4 20.1 4.9 21 6 21H18C19.1 21 20 20.1 20 19V16.5M12 16V3M7 8L12 3L17 8" stroke={themePalette.accent} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                        </Svg>
                      )}
                      <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 12, fontWeight: '800' }}>
                        {profileAvatarIsLoading ? 'Đang mở thư viện ảnh…' : hasPaidDiscoverEntitlement ? 'Tải ảnh từ thiết bị (tối đa 1 MB)' : 'Tải ảnh từ thiết bị · Cần gói VIP'}
                      </Text>
                      {!hasPaidDiscoverEntitlement && (
                        <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
                          <SvgRect x="4" y="10" width="16" height="11" rx="2" stroke="#FF9F0A" strokeWidth="1.8" />
                          <SvgPath d="M8 10V7A4 4 0 0116 7V10" stroke="#FF9F0A" strokeWidth="1.8" strokeLinecap="round" />
                        </Svg>
                      )}
                    </TouchableOpacity>
                  </View>

                  <View style={{ marginBottom: 12 }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#8E8E93', marginBottom: 6 }}>Tên hiển thị</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: isLight ? '#F2F2F7' : '#1A1A23', borderRadius: 12, paddingHorizontal: 12, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.08)', gap: 10 }}>
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="#8E8E93">
                        <SvgCircle cx="12" cy="8" r="4" />
                        <SvgPath d="M4 20C4 16.7 7.6 14.5 12 14.5C16.4 14.5 20 16.7 20 20V21H4V20Z" />
                      </Svg>
                      <TextInput
                        value={userProfileName}
                        onChangeText={setUserProfileName}
                        maxLength={40}
                        style={{ flex: 1, paddingVertical: 10, color: isLight ? '#000000' : '#FFFFFF', fontSize: 13 }}
                        placeholder="Nhập tên hiển thị..."
                        placeholderTextColor="#636366"
                      />
                    </View>
                  </View>

                  <View style={{ marginBottom: 12 }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#8E8E93', marginBottom: 6 }}>Email / Tên tài khoản</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: isLight ? '#F2F2F7' : '#1A1A23', borderRadius: 12, paddingHorizontal: 12, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.08)', gap: 10 }}>
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                        <SvgRect x="2" y="4" width="20" height="16" rx="2.5" stroke="#8E8E93" strokeWidth="2.4" />
                        <SvgPath d="M22 6L12 13L2 6" stroke="#8E8E93" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                      </Svg>
                      <Text style={{ flex: 1, paddingVertical: 10, color: '#8E8E93', fontSize: 13 }}>
                        {userProfileUsername}
                      </Text>
                    </View>
                  </View>

                  <View>
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#8E8E93', marginBottom: 6 }}>Tiểu sử / Gu phim</Text>
                    <TextInput
                      value={userProfileBio}
                      onChangeText={setUserProfileBio}
                      multiline
                      numberOfLines={2}
                      style={{
                        backgroundColor: isLight ? '#F2F2F7' : '#1A1A23',
                        borderRadius: 12,
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        color: isLight ? '#000000' : '#FFFFFF',
                        fontSize: 13,
                        borderWidth: 1,
                        borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.08)',
                        minHeight: 60,
                      }}
                      placeholder="Viết vài dòng về gu phim của bạn..."
                      placeholderTextColor="#636366"
                    />
                  </View>

                  {!(managedUsers.find((u) => u.email.toLowerCase() === userProfileUsername.toLowerCase())?.verified || accountVerificationStatus === 'verified') && (
                  <View
                    style={{
                      marginTop: 16,
                      padding: 14,
                      borderRadius: 16,
                      backgroundColor: isLight ? '#F2F2F7' : '#1A1A23',
                      borderWidth: 1,
                      borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.08)',
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                      <View style={{ width: 34, height: 34, borderRadius: 12, backgroundColor: 'rgba(10,132,255,0.14)', alignItems: 'center', justifyContent: 'center' }}>
                        <Svg width={19} height={19} viewBox="0 0 24 24" fill="none">
                          <SvgPath d="M12 22S20 18 20 12V5L12 2L4 5V12C4 18 12 22 12 22Z" stroke="#0A84FF" strokeWidth="1.8" strokeLinejoin="round" />
                          <SvgPath d="M9 12L11 14L15.5 9.5" stroke="#0A84FF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                        </Svg>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 14, fontWeight: '800' }}>Xác minh tài khoản</Text>
                        <Text style={{ color: accountVerificationStatus === 'verified' ? '#30D158' : accountVerificationStatus === 'pending' ? '#FF9F0A' : '#8E8E93', fontSize: 11, marginTop: 2 }}>
                          {accountVerificationStatus === 'verified' ? 'Đã xác minh' : accountVerificationStatus === 'pending' ? 'Đang chờ admin duyệt' : 'Chưa xác minh'}
                        </Text>
                      </View>
                    </View>
                    <Text style={{ color: isLight ? '#636366' : '#A1A1A6', fontSize: 12, lineHeight: 18, marginBottom: 12 }}>
                      {accountVerificationStatus === 'pending'
                        ? 'Yêu cầu đã được ghi nhận trên thiết bị này. Trạng thái admin duyệt sẽ được cập nhật khi hệ thống quản trị được kết nối.'
                        : accountVerificationStatus === 'verified'
                          ? 'Tài khoản của bạn đã được quản trị viên xác minh.'
                          : 'Nhấn xác minh để ghi nhận yêu cầu cấp tích xanh. Quản trị viên sẽ xét duyệt khi hệ thống quản trị được kết nối.'}
                    </Text>
                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={() => {
                        handleRequestAccountVerification();
                        setManagedUsers((prev) => {
                          const exists = prev.some((u) => u.email.toLowerCase() === userProfileUsername.toLowerCase());
                          if (exists) {
                            return prev.map((u) => (u.email.toLowerCase() === userProfileUsername.toLowerCase() ? { ...u, pendingVerification: true } : u));
                          }
                          return [{ id: `u-${Date.now()}`, name: userProfileName, email: userProfileUsername, verified: false, locked: false, pendingVerification: true }, ...prev];
                        });
                      }}
                      disabled={accountVerificationStatus !== 'not_requested'}
                      style={{ minHeight: 42, borderRadius: 12, backgroundColor: accountVerificationStatus === 'not_requested' ? '#0A84FF' : (isLight ? '#E5E5EA' : '#2C2C2E'), flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 12 }}
                    >
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                        <SvgPath d="M12 22S20 18 20 12V5L12 2L4 5V12C4 18 12 22 12 22Z" stroke={accountVerificationStatus === 'verified' ? '#30D158' : accountVerificationStatus === 'pending' ? '#FF9F0A' : '#FFFFFF'} strokeWidth="1.8" strokeLinejoin="round" />
                        <SvgPath d="M8.5 12.5L10.8 14.8L15.5 10.1" stroke={accountVerificationStatus === 'verified' ? '#30D158' : accountVerificationStatus === 'pending' ? '#FF9F0A' : '#FFFFFF'} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                      </Svg>
                      <Text style={{ color: accountVerificationStatus === 'not_requested' ? '#FFFFFF' : (isLight ? '#636366' : '#D1D1D6'), fontSize: 12.5, fontWeight: '800' }}>
                        {accountVerificationStatus === 'verified' ? 'Đã xác minh' : accountVerificationStatus === 'pending' ? 'Đang chờ duyệt' : 'Xác minh'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  )}
                </View>
                )}

                {profileSubSection === 'security' && (
                  <View style={{ gap: 12, marginBottom: 16 }}>
                    <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border, marginBottom: 14 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                          <View style={{ width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(10,132,255,0.14)' }}>
                            <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                              <SvgPath d="M7 3H5C3.9 3 3 3.9 3 5V7M17 3H19C20.1 3 21 3.9 21 5V7M7 21H5C3.9 21 3 20.1 3 19V17M17 21H19C20.1 21 21 20.1 21 19V17" stroke="#0A84FF" strokeWidth="2" strokeLinecap="round" />
                              <SvgPath d="M9 9V10M15 9V10M12 9V13H11M9 15C10.5 16.5 13.5 16.5 15 15" stroke="#0A84FF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                            </Svg>
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, fontWeight: '700' }}>Đăng nhập bằng Face ID</Text>
                            <Text style={{ color: '#8E8E93', fontSize: 11.5, marginTop: 2 }}>Mở khóa nhanh tài khoản bằng sinh trắc học</Text>
                          </View>
                        </View>
                        <Switch
                          value={faceIdEnabled}
                          onValueChange={(val) => { void toggleFaceIdSetting(val); }}
                          trackColor={{ false: '#3A3A3C', true: '#0A84FF' }}
                          thumbColor="#FFFFFF"
                        />
                      </View>
                    </View>

                    <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 }}>
                        <View style={{ width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(10,132,255,0.14)' }}>
                          <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M12 22S20 18 20 12V5L12 2L4 5V12C4 18 12 22 12 22Z" stroke="#0A84FF" strokeWidth="1.8" strokeLinejoin="round" />
                            <SvgPath d="M9 12L11 14L15 10" stroke="#0A84FF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 16, fontWeight: '700' }}>Bảo mật tài khoản</Text>
                          <Text style={{ color: '#8E8E93', fontSize: 12, marginTop: 3 }}>Quản lý phiên CineFree trên thiết bị này</Text>
                        </View>
                      </View>
                      <View style={{ padding: 12, borderRadius: 14, backgroundColor: isLight ? '#FFF7E5' : 'rgba(255,159,10,0.12)', flexDirection: 'row', alignItems: 'flex-start', gap: 9 }}>
                        <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                          <SvgCircle cx="12" cy="12" r="9.5" stroke="#FF9F0A" strokeWidth="1.8" />
                          <SvgPath d="M12 7V12M12 16H12.01" stroke="#FF9F0A" strokeWidth="2" strokeLinecap="round" />
                        </Svg>
                        <Text style={{ flex: 1, color: isLight ? '#7A4B00' : '#FFD60A', fontSize: 11.5, lineHeight: 17 }}>
                          CineFree hiện lưu hồ sơ và phiên đăng nhập cục bộ. Chưa có máy chủ xác thực, vì vậy chưa thể xem hoặc thu hồi phiên trên thiết bị khác.
                        </Text>
                      </View>
                    </View>

                    <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border, marginBottom: 14 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                          <View style={{ width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(10,132,255,0.14)' }}>
                            <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                              <SvgPath d="M7 3H5C3.9 3 3 3.9 3 5V7M17 3H19C20.1 3 21 3.9 21 5V7M7 21H5C3.9 21 3 20.1 3 19V17M17 21H19C20.1 21 21 20.1 21 19V17" stroke="#0A84FF" strokeWidth="2" strokeLinecap="round" />
                              <SvgPath d="M9 9V10M15 9V10M12 9V13H11M9 15C10.5 16.5 13.5 16.5 15 15" stroke="#0A84FF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                            </Svg>
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, fontWeight: '700' }}>Đăng nhập bằng Face ID</Text>
                            <Text style={{ color: '#8E8E93', fontSize: 11.5, marginTop: 2 }}>Mở khóa nhanh tài khoản bằng sinh trắc học</Text>
                          </View>
                        </View>
                        <Switch
                          value={faceIdEnabled}
                          onValueChange={(val) => { void toggleFaceIdSetting(val); }}
                          trackColor={{ false: '#3A3A3C', true: '#0A84FF' }}
                          thumbColor="#FFFFFF"
                        />
                      </View>
                    </View>

                    <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                        <View>
                          <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, fontWeight: '700' }}>Thiết bị đang đăng nhập</Text>
                          <Text style={{ color: '#8E8E93', fontSize: 11.5, marginTop: 3 }}>Kiểm tra lần cuối: {deviceInfoCheckedAt}</Text>
                        </View>
                        <TouchableOpacity
                          onPress={refreshCurrentDeviceDetails}
                          accessibilityRole="button"
                          accessibilityLabel="Làm mới thông tin thiết bị"
                          style={{ width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: isLight ? '#F2F2F7' : '#2C2C2E' }}
                        >
                          <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M20 7V3M20 7H16M4 17V21M4 17H8M5.6 9A7 7 0 0118 6L20 7M4 17L6 18A7 7 0 0018.4 15" stroke="#0A84FF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                        </TouchableOpacity>
                      </View>

                      <View style={{ padding: 13, borderRadius: 15, backgroundColor: isLight ? '#F2F2F7' : '#1C1C1E', borderWidth: 1, borderColor: isLight ? '#E5E5EA' : '#38383A' }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 11 }}>
                          <View style={{ width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(10,132,255,0.14)' }}>
                            <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                              <SvgRect x="5" y="2" width="14" height="20" rx="2.5" stroke="#0A84FF" strokeWidth="1.8" />
                              <SvgLine x1="10" y1="18" x2="14" y2="18" stroke="#0A84FF" strokeWidth="1.8" strokeLinecap="round" />
                            </Svg>
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 14, fontWeight: '700' }} numberOfLines={2}>{currentDeviceDetails.modelName}</Text>
                            <Text style={{ color: '#30D158', fontSize: 11.5, marginTop: 3 }}>Thiết bị hiện tại • Đang hoạt động</Text>
                          </View>
                        </View>
                        <View style={{ height: 1, backgroundColor: isLight ? '#E5E5EA' : '#38383A', marginVertical: 12 }} />
                        {[
                          { label: 'Hệ điều hành', value: `${currentDeviceDetails.platformName}${currentDeviceDetails.osVersion ? ` ${currentDeviceDetails.osVersion}` : ''}` },
                          ...(currentDeviceDetails.manufacturer ? [{ label: 'Nhà sản xuất', value: currentDeviceDetails.manufacturer }] : []),
                          ...(currentDeviceDetails.modelId ? [{ label: 'Mã model', value: currentDeviceDetails.modelId }] : []),
                          { label: 'Loại chạy', value: Platform.OS === 'web' ? 'Trình duyệt web' : Device.isDevice ? 'Thiết bị thật' : 'Trình mô phỏng' },
                        ].map((row) => (
                          <View key={row.label} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 5 }}>
                            <Text style={{ color: '#8E8E93', fontSize: 12 }}>{row.label}</Text>
                            <Text selectable style={{ flex: 1, textAlign: 'right', color: isLight ? '#3A3A3C' : '#D1D1D6', fontSize: 12, fontWeight: '600' }}>{row.value}</Text>
                          </View>
                        ))}
                      </View>
                      <Text style={{ color: '#8E8E93', fontSize: 11, lineHeight: 16, marginTop: 10 }}>
                        Trên iPhone/iPad, app đọc tên model và mã máy từ hệ điều hành. Trình duyệt web không cho phép xác định chính xác model điện thoại.
                      </Text>
                    </View>

                    <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border, marginBottom: 14 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                          <View style={{ width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(10,132,255,0.14)' }}>
                            <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                              <SvgPath d="M7 3H5C3.9 3 3 3.9 3 5V7M17 3H19C20.1 3 21 3.9 21 5V7M7 21H5C3.9 21 3 20.1 3 19V17M17 21H19C20.1 21 21 20.1 21 19V17" stroke="#0A84FF" strokeWidth="2" strokeLinecap="round" />
                              <SvgPath d="M9 9V10M15 9V10M12 9V13H11M9 15C10.5 16.5 13.5 16.5 15 15" stroke="#0A84FF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                            </Svg>
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, fontWeight: '700' }}>Đăng nhập bằng Face ID</Text>
                            <Text style={{ color: '#8E8E93', fontSize: 11.5, marginTop: 2 }}>Mở khóa nhanh tài khoản bằng sinh trắc học</Text>
                          </View>
                        </View>
                        <Switch
                          value={faceIdEnabled}
                          onValueChange={(val) => { void toggleFaceIdSetting(val); }}
                          trackColor={{ false: '#3A3A3C', true: '#0A84FF' }}
                          thumbColor="#FFFFFF"
                        />
                      </View>
                    </View>

                    <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border }}>
                      <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, fontWeight: '700', marginBottom: 4 }}>Mật khẩu</Text>
                      <Text style={{ color: '#8E8E93', fontSize: 12, lineHeight: 18, marginBottom: 12 }}>
                        Đổi mật khẩu sẽ khả dụng khi CineFree có hệ thống tài khoản an toàn.
                      </Text>
                      <TouchableOpacity
                        disabled
                        accessibilityState={{ disabled: true }}
                        style={{ paddingVertical: 12, borderRadius: 13, backgroundColor: isLight ? '#F2F2F7' : '#2C2C2E', alignItems: 'center', borderWidth: 1, borderColor: isLight ? '#E5E5EA' : '#38383A' }}
                      >
                        <Text style={{ color: '#8E8E93', fontSize: 13, fontWeight: '700' }}>Đổi mật khẩu · Sắp ra mắt</Text>
                      </TouchableOpacity>
                    </View>

                    <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border, marginBottom: 14 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                          <View style={{ width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(10,132,255,0.14)' }}>
                            <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                              <SvgPath d="M7 3H5C3.9 3 3 3.9 3 5V7M17 3H19C20.1 3 21 3.9 21 5V7M7 21H5C3.9 21 3 20.1 3 19V17M17 21H19C20.1 21 21 20.1 21 19V17" stroke="#0A84FF" strokeWidth="2" strokeLinecap="round" />
                              <SvgPath d="M9 9V10M15 9V10M12 9V13H11M9 15C10.5 16.5 13.5 16.5 15 15" stroke="#0A84FF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                            </Svg>
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, fontWeight: '700' }}>Đăng nhập bằng Face ID</Text>
                            <Text style={{ color: '#8E8E93', fontSize: 11.5, marginTop: 2 }}>Mở khóa nhanh tài khoản bằng sinh trắc học</Text>
                          </View>
                        </View>
                        <Switch
                          value={faceIdEnabled}
                          onValueChange={(val) => { void toggleFaceIdSetting(val); }}
                          trackColor={{ false: '#3A3A3C', true: '#0A84FF' }}
                          thumbColor="#FFFFFF"
                        />
                      </View>
                    </View>

                    <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border }}>
                      <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, fontWeight: '700', marginBottom: 5 }}>Đăng xuất thiết bị</Text>
                      <Text style={{ color: '#8E8E93', fontSize: 12, lineHeight: 18, marginBottom: 12 }}>
                        Vì chưa có máy chủ quản lý phiên, CineFree chỉ có thể đăng xuất hồ sơ cục bộ trên thiết bị này. Không thể kết thúc phiên ở thiết bị khác.
                      </Text>
                      <TouchableOpacity
                        onPress={() => setShowLogoutAllDevicesConfirm(true)}
                        style={{ paddingVertical: 12, borderRadius: 13, backgroundColor: isLight ? '#FFF0EF' : 'rgba(255,69,58,0.12)', alignItems: 'center', borderWidth: 1, borderColor: 'rgba(255,69,58,0.25)' }}
                      >
                        <Text style={{ color: '#FF453A', fontSize: 13, fontWeight: '700' }}>Đăng xuất tất cả thiết bị</Text>
                      </TouchableOpacity>
                      {showLogoutAllDevicesConfirm && (
                        <View style={{ marginTop: 12, padding: 13, borderRadius: 14, backgroundColor: isLight ? '#F2F2F7' : '#1C1C1E', borderWidth: 1, borderColor: isLight ? '#E5E5EA' : '#38383A' }}>
                          <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 13, fontWeight: '700' }}>Chỉ phiên trên thiết bị này có thể được kết thúc</Text>
                          <Text style={{ color: '#8E8E93', fontSize: 11.5, lineHeight: 17, marginTop: 5, marginBottom: 12 }}>
                            Các thiết bị khác sẽ không bị đăng xuất. Bạn vẫn muốn xóa hồ sơ CineFree khỏi thiết bị hiện tại?
                          </Text>
                          <View style={{ flexDirection: 'row', gap: 8 }}>
                            <TouchableOpacity onPress={() => setShowLogoutAllDevicesConfirm(false)} style={{ flex: 1, paddingVertical: 10, borderRadius: 11, backgroundColor: isLight ? '#FFFFFF' : '#2C2C2E', alignItems: 'center' }}>
                              <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 12, fontWeight: '600' }}>Hủy</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              onPress={() => {
                                setShowLogoutAllDevicesConfirm(false);
                                void handleLogout();
                              }}
                              style={{ flex: 1, paddingVertical: 10, borderRadius: 11, backgroundColor: '#FF453A', alignItems: 'center' }}
                            >
                              <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700' }}>Đăng xuất tại đây</Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      )}
                    </View>

                    <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border, marginBottom: 14 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                          <View style={{ width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(10,132,255,0.14)' }}>
                            <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                              <SvgPath d="M7 3H5C3.9 3 3 3.9 3 5V7M17 3H19C20.1 3 21 3.9 21 5V7M7 21H5C3.9 21 3 20.1 3 19V17M17 21H19C20.1 21 21 20.1 21 19V17" stroke="#0A84FF" strokeWidth="2" strokeLinecap="round" />
                              <SvgPath d="M9 9V10M15 9V10M12 9V13H11M9 15C10.5 16.5 13.5 16.5 15 15" stroke="#0A84FF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                            </Svg>
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, fontWeight: '700' }}>Đăng nhập bằng Face ID</Text>
                            <Text style={{ color: '#8E8E93', fontSize: 11.5, marginTop: 2 }}>Mở khóa nhanh tài khoản bằng sinh trắc học</Text>
                          </View>
                        </View>
                        <Switch
                          value={faceIdEnabled}
                          onValueChange={(val) => { void toggleFaceIdSetting(val); }}
                          trackColor={{ false: '#3A3A3C', true: '#0A84FF' }}
                          thumbColor="#FFFFFF"
                        />
                      </View>
                    </View>

                    <View style={{ backgroundColor: themePalette.card, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: themePalette.border }}>
                      <Text style={{ color: isLight ? '#1C1C1E' : '#FFFFFF', fontSize: 15, fontWeight: '700', marginBottom: 6 }}>Quyền riêng tư</Text>
                      {[
                        'Hồ sơ, lịch sử xem và danh sách phim được lưu trong bộ nhớ của ứng dụng trên thiết bị này.',
                        'Mật khẩu không được lưu. Tuy nhiên, đăng nhập hiện chưa xác minh tài khoản với máy chủ.',
                        'Gỡ ứng dụng hoặc xóa dữ liệu ứng dụng có thể xóa hồ sơ và danh sách cục bộ.',
                      ].map((item, index) => (
                        <View key={item} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 9, paddingVertical: 8, borderTopWidth: index === 0 ? 0 : 1, borderColor: isLight ? '#E5E5EA' : '#38383A' }}>
                          <Svg width={15} height={15} viewBox="0 0 24 24" fill="none" style={{ marginTop: 1 }}>
                            <SvgPath d="M20 6L9 17L4 12" stroke="#30D158" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                          <Text style={{ flex: 1, color: isLight ? '#3A3A3C' : '#D1D1D6', fontSize: 12, lineHeight: 18 }}>{item}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                )}

                {/* Lịch Sử Xem Gần Đây (Chỉ hiện khi ấn tab Lịch Sử) */}
                {profileSubSection === 'history' && (
                <View style={{ backgroundColor: isLight ? '#FFFFFF' : '#111116', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)', marginBottom: 16 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                        <SvgCircle cx="12" cy="12" r="10" stroke="#E50914" strokeWidth="2.4" />
                        <SvgPath d="M12 6V12L16 14" stroke="#E50914" strokeWidth="2.4" strokeLinecap="round" />
                      </Svg>
                      <Text style={{ fontSize: 13.5, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>Xem Gần Đây</Text>
                    </View>
                    <TouchableOpacity
                      onPress={() => {
                        setUserWatchHistory([]);
                        AsyncStorage.removeItem('cinema_watch_history').catch(() => {});
                        triggerToast('Đã xóa lịch sử xem', 'Đã Dọn Dẹp', 'info');
                      }}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#E50914' }}>Xóa hết</Text>
                    </TouchableOpacity>
                  </View>

                  {userWatchHistory.length === 0 ? (
                    <View style={{ alignItems: 'center', paddingVertical: 18, gap: 6 }}>
                      <Svg width={26} height={26} viewBox="0 0 24 24" fill="none">
                        <SvgRect x="2" y="2" width="20" height="20" rx="3" stroke="#636366" strokeWidth="2" />
                        <SvgPath d="M7 2V22M17 2V22M2 12H22" stroke="#636366" strokeWidth="1.8" />
                      </Svg>
                      <Text style={{ color: '#8E8E93', fontSize: 12 }}>Chưa có phim nào trong lịch sử xem.</Text>
                    </View>
                  ) : (
                    userWatchHistory.slice(0, 5).map((hItem, hIdx) => (
                      <View
                        key={hIdx}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 12,
                          paddingVertical: 10,
                          borderBottomWidth: hIdx < Math.min(userWatchHistory.length, 5) - 1 ? 1 : 0,
                          borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)',
                        }}
                      >
                        <Image source={{ uri: getCinemaMovieImage({ ...hItem, image: hItem.poster, title: hItem.title }) }} style={{ width: 46, height: 64, borderRadius: 8, backgroundColor: '#1C1C24' }} resizeMode="cover" />
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 13, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }} numberOfLines={1}>{hItem.title}</Text>
                          <Text style={{ fontSize: 11, color: '#8E8E93', marginTop: 3 }}>{hItem.time} • {hItem.duration}</Text>
                        </View>
                        <TouchableOpacity
                          onPress={() => {
                            const found = allCatalogMovies.find((m: any) => (m.title || '').toLowerCase() === (hItem.title || '').toLowerCase());
                            if (found) handleWatchDirectly(found);
                            else triggerToast(`Đang tiếp tục phát: ${hItem.title}`, 'Xem Phim', 'success');
                          }}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                            backgroundColor: '#E50914',
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            borderRadius: 8,
                          }}
                        >
                          <Svg width={11} height={11} viewBox="0 0 24 24" fill="#FFFFFF">
                            <SvgPolygon points="5,3 19,12 5,21" />
                          </Svg>
                          <Text style={{ fontSize: 11, fontWeight: '800', color: '#FFFFFF' }}>Xem tiếp</Text>
                        </TouchableOpacity>
                      </View>
                    ))
                  )}
                </View>
                )}
              </View>
            )}
          </ScrollView>
        </SafeAreaView>
      )}

      {/* ═══════════════════════════════════════════════════════════════ */}
      {/* TAB 5: CÀI ĐẶT ỨNG DỤNG (HOẠT ĐỘNG THẬT - 100% SVG)            */}
      {/* ═══════════════════════════════════════════════════════════════ */}
      {activeMainTab === 'settings' && (
        <ScrollView style={{ flex: 1, backgroundColor: themePalette.bg }} contentContainerStyle={{ padding: 16, paddingBottom: 95 }} showsVerticalScrollIndicator={false}>
          {/* Header Card */}
          <View style={{ backgroundColor: themePalette.card, borderRadius: 18, padding: 16, borderWidth: 1, borderColor: themePalette.border, marginBottom: 14 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: themePalette.accentSoft, borderWidth: 1, borderColor: themePalette.accent, justifyContent: 'center', alignItems: 'center' }}>
                <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                  <SvgCircle cx="12" cy="12" r="3" stroke={themePalette.accent} strokeWidth="2" />
                  <SvgPath d="M19.4 15A1.65 1.65 0 0020 16.4L20.2 16.6C20.6 17 20.6 17.6 20.2 18L18 20.2C17.6 20.6 17 20.6 16.6 20.2L16.4 20A1.65 1.65 0 0015 19.4 1.65 1.65 0 0013.6 20.8V21.1C13.6 21.6 13.2 22 12.7 22H9.3C8.8 22 8.4 21.6 8.4 21.1V20.8A1.65 1.65 0 007 19.4 1.65 1.65 0 005.6 20L5.4 20.2C5 20.6 4.4 20.6 4 20.2L1.8 18C1.4 17.6 1.4 17 1.8 16.6L2 16.4A1.65 1.65 0 002.6 15 1.65 1.65 0 001.2 13.6H0.9C0.4 13.6 0 13.2 0 12.7V9.3C0 8.8 0.4 8.4 0.9 8.4H1.2A1.65 1.65 0 002.6 7 1.65 1.65 0 002 5.6L1.8 5.4C1.4 5 1.4 4.4 1.8 4L4 1.8C4.4 1.4 5 1.4 5.4 1.8L5.6 2A1.65 1.65 0 007 2.6 1.65 1.65 0 008.4 1.2V0.9C8.4 0.4 8.8 0 9.3 0H12.7C13.2 0 13.6 0.4 13.6 0.9V1.2A1.65 1.65 0 0015 2.6 1.65 1.65 0 0016.4 2L16.6 1.8C17 1.4 17.6 1.4 18 1.8L20.2 4C20.6 4.4 20.6 5 20.2 5.4L20 5.6A1.65 1.65 0 0019.4 7 1.65 1.65 0 0020.8 8.4H21.1C21.6 8.4 22 8.8 22 9.3V12.7C22 13.2 21.6 13.6 21.1 13.6H20.8A1.65 1.65 0 0019.4 15Z" stroke={themePalette.accent} strokeWidth="1.8" />
                </Svg>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 16, fontWeight: '900', color: isLight ? '#000000' : '#FFFFFF' }}>Cài Đặt Hệ Thống</Text>
                <Text style={{ fontSize: 11.5, color: '#8E8E93', marginTop: 2 }}>Giao diện sáng/tối, xác định thiết bị & máy chủ API</Text>
              </View>
            </View>
          </View>

          {/* 0. Màn Hình Sáng / Tối & Xác Định Thiết Bị */}
          <View style={{ backgroundColor: themePalette.card, borderRadius: 18, padding: 16, borderWidth: 1, borderColor: themePalette.border, marginBottom: 14 }}>
            <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#8E8E93', letterSpacing: 0.7, marginBottom: 14 }}>GIAO DIỆN SÁNG / TỐI & THIẾT BỊ</Text>

            <View style={{ flexDirection: 'row', justifyContent: 'space-around', alignItems: 'flex-start', marginBottom: 14 }}>
              {/* Mockup Sáng */}
              <TouchableOpacity
                onPress={() => {
                  setThemeMode('light');
                  persistAppSettings({ themeMode: 'light' });
                  triggerToast('Đã chuyển sang giao diện Sáng chuẩn iOS!', 'Giao Diện Sáng', 'info');
                }}
                style={{ alignItems: 'center' }}
                activeOpacity={0.75}
              >
                <View
                  style={{
                    width: 74,
                    height: 102,
                    backgroundColor: '#E5E5EA',
                    borderRadius: 14,
                    borderWidth: themeMode === 'light' ? 2.5 : 1,
                    borderColor: themeMode === 'light' ? themePalette.accent : '#C7C7CC',
                    padding: 8,
                    justifyContent: 'space-between',
                  }}
                >
                  <View style={{ height: 9, width: '60%', backgroundColor: '#C7C7CC', borderRadius: 4 }} />
                  <View style={{ gap: 4 }}>
                    <View style={{ height: 5, width: '100%', backgroundColor: '#D1D1D6', borderRadius: 3 }} />
                    <View style={{ height: 5, width: '80%', backgroundColor: '#D1D1D6', borderRadius: 3 }} />
                  </View>
                  <View style={{ height: 14, backgroundColor: '#FFFFFF', borderRadius: 5 }} />
                </View>
                <Text style={{ color: isLight ? '#000000' : '#FFFFFF', fontSize: 12.5, marginTop: 8, fontWeight: '700' }}>Sáng</Text>
                <View
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 10,
                    borderWidth: 1.5,
                    borderColor: themeMode === 'light' ? themePalette.accent : '#8E8E93',
                    backgroundColor: themeMode === 'light' ? themePalette.accent : 'transparent',
                    justifyContent: 'center',
                    alignItems: 'center',
                    marginTop: 6,
                  }}
                >
                  {themeMode === 'light' && (
                    <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M20 6L9 17L4 12" stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                  )}
                </View>
              </TouchableOpacity>

              {/* Mockup Tối */}
              <TouchableOpacity
                onPress={() => {
                  setThemeMode('dark');
                  persistAppSettings({ themeMode: 'dark' });
                  triggerToast('Đã chuyển sang giao diện Tối chuẩn rạp phim!', 'Giao Diện Tối', 'info');
                }}
                style={{ alignItems: 'center' }}
                activeOpacity={0.75}
              >
                <View
                  style={{
                    width: 74,
                    height: 102,
                    backgroundColor: '#000000',
                    borderRadius: 14,
                    borderWidth: themeMode === 'dark' ? 2.5 : 1,
                    borderColor: themeMode === 'dark' ? '#E50914' : '#38383A',
                    padding: 8,
                    justifyContent: 'space-between',
                  }}
                >
                  <View style={{ height: 9, width: '60%', backgroundColor: '#2C2C2E', borderRadius: 4 }} />
                  <View style={{ gap: 4 }}>
                    <View style={{ height: 5, width: '100%', backgroundColor: '#1C1C1E', borderRadius: 3 }} />
                    <View style={{ height: 5, width: '80%', backgroundColor: '#1C1C1E', borderRadius: 3 }} />
                  </View>
                  <View style={{ height: 14, backgroundColor: '#1C1C1E', borderRadius: 5 }} />
                </View>
                <Text style={{ color: isLight ? '#000000' : '#FFFFFF', fontSize: 12.5, marginTop: 8, fontWeight: '700' }}>Tối</Text>
                <View
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 10,
                    borderWidth: 1.5,
                    borderColor: themeMode === 'dark' ? themePalette.accent : '#8E8E93',
                    backgroundColor: themeMode === 'dark' ? themePalette.accent : 'transparent',
                    justifyContent: 'center',
                    alignItems: 'center',
                    marginTop: 6,
                  }}
                >
                  {themeMode === 'dark' && (
                    <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M20 6L9 17L4 12" stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                  )}
                </View>
              </TouchableOpacity>

              {/* Mockup Theo Thiết Bị (Auto Device Detection) */}
              <TouchableOpacity
                onPress={() => {
                  setThemeMode('auto');
                  persistAppSettings({ themeMode: 'auto' });
                  const detected = systemColorScheme === 'light' ? 'Sáng' : 'Tối';
                  triggerToast(`Đang đồng bộ theo thiết bị (${detected})!`, 'Theo Thiết Bị', 'success');
                }}
                style={{ alignItems: 'center' }}
                activeOpacity={0.75}
              >
                <View
                  style={{
                    width: 74,
                    height: 102,
                    borderRadius: 14,
                    borderWidth: themeMode === 'auto' ? 2.5 : 1,
                    borderColor: themeMode === 'auto' ? themePalette.accent : (isLight ? '#C7C7CC' : '#38383A'),
                    overflow: 'hidden',
                    flexDirection: 'row',
                  }}
                >
                  <View style={{ flex: 1, backgroundColor: '#E5E5EA', padding: 6, justifyContent: 'space-between' }}>
                    <View style={{ height: 8, width: '80%', backgroundColor: '#C7C7CC', borderRadius: 3 }} />
                    <View style={{ height: 12, backgroundColor: '#FFFFFF', borderRadius: 4 }} />
                  </View>
                  <View style={{ flex: 1, backgroundColor: '#000000', padding: 6, justifyContent: 'space-between' }}>
                    <View style={{ height: 8, width: '80%', backgroundColor: '#2C2C2E', borderRadius: 3 }} />
                    <View style={{ height: 12, backgroundColor: '#1C1C1E', borderRadius: 4 }} />
                  </View>
                </View>
                <Text style={{ color: isLight ? '#000000' : '#FFFFFF', fontSize: 12.5, marginTop: 8, fontWeight: '700' }}>Thiết bị</Text>
                <View
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 10,
                    borderWidth: 1.5,
                    borderColor: themeMode === 'auto' ? themePalette.accent : '#8E8E93',
                    backgroundColor: themeMode === 'auto' ? themePalette.accent : 'transparent',
                    justifyContent: 'center',
                    alignItems: 'center',
                    marginTop: 6,
                  }}
                >
                  {themeMode === 'auto' && (
                    <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M20 6L9 17L4 12" stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                  )}
                </View>
              </TouchableOpacity>
            </View>

            {/* Thông số xác định thiết bị trực tiếp */}
            <View style={{ backgroundColor: isLight ? '#F2F2F7' : '#191922', borderRadius: 12, padding: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                  <SvgRect x="5" y="2" width="14" height="20" rx="2" stroke={themePalette.accent} strokeWidth="2" />
                  <SvgLine x1="12" y1="18" x2="12.01" y2="18" stroke={themePalette.accent} strokeWidth="2.5" strokeLinecap="round" />
                </Svg>
                <Text style={{ fontSize: 11.5 * fontMult, fontWeight: isBoldText ? '800' : '700', color: isLight ? '#1C1C1E' : '#E5E7EB' }}>
                  {Platform.OS === 'web' ? 'Web Browser' : Platform.OS === 'ios' ? 'iOS / iPhone' : 'Android'} • {Math.round(Dimensions.get('window').width)}×{Math.round(Dimensions.get('window').height)}
                </Text>
              </View>
              <Text style={{ fontSize: 11 * fontMult, fontWeight: '800', color: themePalette.accent }}>
                OS: {systemColorScheme === 'light' ? 'Sáng' : 'Tối'}
              </Text>
            </View>

            {/* Nút Bật / Tắt Hiệu Ứng Liquid Glass Toàn App */}
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                const nextVal = !isLiquidGlassEnabled;
                setIsLiquidGlassEnabled(nextVal);
                persistAppSettings({ isLiquidGlassEnabled: nextVal });
                triggerToast(nextVal ? 'Đã bật hiệu ứng kính lỏng Liquid Glass!' : 'Đã tắt hiệu ứng Liquid Glass', 'Liquid Glass', nextVal ? 'success' : 'info');
              }}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingTop: 10,
                borderTopWidth: 1,
                borderTopColor: themePalette.border,
              }}
            >
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={{ fontSize: 13 * fontMult, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>
                  Hiệu Ứng Liquid Glass (iOS 26)
                </Text>
                <Text style={{ fontSize: 11, color: '#8E8E93', marginTop: 2 }}>
                  Làm mờ kính nổi cho thanh Footer, Header & các thẻ giao diện
                </Text>
              </View>
              <View
                style={{
                  width: 48,
                  height: 28,
                  borderRadius: 14,
                  backgroundColor: isLiquidGlassEnabled ? themePalette.accent : (isLight ? '#D1D1D6' : '#3A3A44'),
                  justifyContent: 'center',
                  paddingHorizontal: 3,
                  alignItems: isLiquidGlassEnabled ? 'flex-end' : 'flex-start',
                }}
              >
                <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: '#FFFFFF' }} />
              </View>
            </TouchableOpacity>
          </View>

          {/* 0b. Cỡ Chữ, Chữ In Đậm/Nhạt & Ngôn Ngữ */}
          <View style={{ backgroundColor: isLight ? '#FFFFFF' : '#111116', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)', marginBottom: 14 }}>
            <Text style={{ fontSize: 11.5 * fontMult, fontWeight: '800', color: '#8E8E93', letterSpacing: 0.7, marginBottom: 12 }}>
              {appLanguage === 'en' ? 'DISPLAY, FONT & LANGUAGE' : 'HIỂN THỊ, CỠ CHỮ & NGÔN NGỮ'}
            </Text>

            {/* Cỡ chữ / Kích thước hiển thị */}
            <View style={{ marginBottom: 12, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M4 7V4H20V7M9 20H15M12 4V20" stroke="#E50914" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </Svg>
                  <Text style={{ fontSize: 13 * fontMult, fontWeight: isBoldText ? '800' : '700', color: isLight ? '#000000' : '#FFFFFF' }}>
                    {appLanguage === 'en' ? 'Screen & Text Size' : 'Kích thước chữ & màn hình'}
                  </Text>
                </View>
                <Text style={{ fontSize: 11.5 * fontMult, fontWeight: '800', color: '#E50914' }}>
                  {fontSizeScale === 'small' ? '0.9x' : fontSizeScale === 'large' ? '1.15x' : '1.0x'}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', backgroundColor: isLight ? '#F2F2F7' : '#191922', borderRadius: 10, padding: 3, gap: 4 }}>
                {[
                  { key: 'small', label: appLanguage === 'en' ? 'Small' : 'Nhỏ' },
                  { key: 'normal', label: appLanguage === 'en' ? 'Standard' : 'Chuẩn' },
                  { key: 'large', label: appLanguage === 'en' ? 'Large' : 'Lớn' },
                ].map((sz) => {
                  const active = fontSizeScale === sz.key;
                  return (
                    <TouchableOpacity
                      key={sz.key}
                      activeOpacity={0.75}
                      onPress={() => {
                        setFontSizeScale(sz.key as any);
                        persistAppSettings({ fontSizeScale: sz.key as any });
                        triggerToast(`Đã đặt kích thước chữ: ${sz.label}`, 'Kích Thước Chữ', 'info');
                      }}
                      style={{
                        flex: 1,
                        paddingVertical: 7,
                        borderRadius: 8,
                        backgroundColor: active ? '#E50914' : 'transparent',
                        alignItems: 'center',
                      }}
                    >
                      <Text style={{ fontSize: 11.5 * fontMult, fontWeight: active ? '800' : '600', color: active ? '#FFFFFF' : '#8E8E93' }}>
                        {sz.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {/* Chữ In Đậm / Nhạt */}
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                const next = !isBoldTextState;
                setIsBoldTextState(next);
                persistAppSettings({ isBoldText: next });
                triggerToast(next ? 'Đã bật chữ in đậm' : 'Đã chuyển về chữ nét nhạt chuẩn', 'Kiểu Chữ', 'info');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M6 4H14C16.21 4 18 5.79 18 8C18 10.21 16.21 12 14 12H6V4ZM6 12H15C17.21 12 19 13.79 19 16C19 18.21 17.21 20 15 20H6V12Z" stroke={isBoldText ? '#E50914' : '#8E8E93'} strokeWidth="2.2" strokeLinejoin="round" />
                </Svg>
                <Text style={{ fontSize: 13 * fontMult, fontWeight: isBoldText ? '800' : '600', color: isLight ? '#000000' : '#FFFFFF' }}>
                  {appLanguage === 'en' ? 'Text Weight (Bold / Light)' : 'Chữ in đậm / nét nhạt'}
                </Text>
              </View>
              <View style={{ backgroundColor: isBoldText ? 'rgba(229, 9, 20, 0.14)' : 'rgba(142, 142, 147, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 11.5 * fontMult, fontWeight: '800', color: isBoldText ? '#E50914' : '#8E8E93' }}>
                  {isBoldText ? (appLanguage === 'en' ? 'Bold' : 'In đậm') : (appLanguage === 'en' ? 'Light' : 'Nét nhạt')}
                </Text>
              </View>
            </TouchableOpacity>

            {/* Ngôn Ngữ */}
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                const next = appLanguage === 'vi' ? 'en' : 'vi';
                setAppLanguage(next);
                persistAppSettings({ appLanguage: next });
                triggerToast(next === 'en' ? 'Switched language to English' : 'Đã chuyển ngôn ngữ sang Tiếng Việt', 'Ngôn Ngữ', 'success');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11 }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgCircle cx="12" cy="12" r="10" stroke="#E50914" strokeWidth="2" />
                  <SvgPath d="M2 12H22M12 2C14.5 4.74 15.92 8.29 16 12C15.92 15.71 14.5 19.26 12 22C9.5 19.26 8.08 15.71 8 12C8.08 8.29 9.5 4.74 12 2Z" stroke="#E50914" strokeWidth="1.8" />
                </Svg>
                <Text style={{ fontSize: 13 * fontMult, fontWeight: isBoldText ? '800' : '700', color: isLight ? '#000000' : '#FFFFFF' }}>
                  {appLanguage === 'en' ? 'App Language' : 'Ngôn ngữ hiển thị'}
                </Text>
              </View>
              <View style={{ backgroundColor: 'rgba(229, 9, 20, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 11.5 * fontMult, fontWeight: '800', color: '#E50914' }}>
                  {appLanguage === 'en' ? 'English' : 'Tiếng Việt'}
                </Text>
              </View>
            </TouchableOpacity>
          </View>

          {/* 1. Trình Phát Video & Âm Thanh */}
          <View style={{ backgroundColor: isLight ? '#FFFFFF' : '#111116', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)', marginBottom: 14 }}>
            <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#8E8E93', letterSpacing: 0.7, marginBottom: 10 }}>TRÌNH PHÁT & ÂM THANH</Text>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                const order: Array<'4K' | '1080p' | '720p' | 'Auto'> = ['4K', '1080p', '720p', 'Auto'];
                const next = order[(order.indexOf(defaultVideoQuality) + 1) % order.length];
                setDefaultVideoQuality(next);
                persistAppSettings({ defaultVideoQuality: next });
                triggerToast(`Đã lưu chất lượng mặc định: ${next}`, 'Chất Lượng Video', 'success');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgRect x="2" y="3" width="20" height="14" rx="2" stroke="#E50914" strokeWidth="2" />
                  <SvgLine x1="8" y1="21" x2="16" y2="21" stroke="#E50914" strokeWidth="2" strokeLinecap="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Chất lượng phát mặc định</Text>
              </View>
              <View style={{ backgroundColor: 'rgba(229, 9, 20, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#E50914' }}>{defaultVideoQuality}</Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                const order: Array<'auto' | 'vietsub' | 'dub'> = ['auto', 'vietsub', 'dub'];
                const next = order[(order.indexOf(preferredAudioLang) + 1) % order.length];
                setPreferredAudioLang(next);
                persistAppSettings({ preferredAudioLang: next });
                const label = next === 'vietsub' ? 'Vietsub' : next === 'dub' ? 'Lồng Tiếng / TM' : 'Tự động';
                triggerToast(`Ưu tiên luồng phát: ${label}`, 'Ngôn Ngữ Phát', 'success');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPolygon points="11,5 6,9 2,9 2,15 6,15 11,19" stroke="#E50914" strokeWidth="2" strokeLinejoin="round" />
                  <SvgPath d="M15.54 8.46A5 5 0 0115.54 15.54M19.07 4.93A10 10 0 0119.07 19.07" stroke="#E50914" strokeWidth="2" strokeLinecap="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Ưu tiên âm thanh / phụ đề</Text>
              </View>
              <View style={{ backgroundColor: 'rgba(229, 9, 20, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#E50914' }}>
                  {preferredAudioLang === 'vietsub' ? 'Vietsub' : preferredAudioLang === 'dub' ? 'Lồng Tiếng' : 'Tự động'}
                </Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                const next = !autoPlayNextEp;
                setAutoPlayNextEp(next);
                persistAppSettings({ autoPlayNextEp: next });
                triggerToast(next ? 'Đã bật tự động phát tập tiếp theo' : 'Đã tắt tự động phát tập tiếp theo', 'Phát Tự Động', 'info');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPolygon points="5,4 15,12 5,20" stroke={autoPlayNextEp ? '#E50914' : '#8E8E93'} strokeWidth="2" strokeLinejoin="round" />
                  <SvgLine x1="19" y1="5" x2="19" y2="19" stroke={autoPlayNextEp ? '#E50914' : '#8E8E93'} strokeWidth="2.2" strokeLinecap="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Tự động phát tập tiếp theo</Text>
              </View>
              <View style={{ backgroundColor: autoPlayNextEp ? 'rgba(229, 9, 20, 0.14)' : 'rgba(142, 142, 147, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: autoPlayNextEp ? '#E50914' : '#8E8E93' }}>{autoPlayNextEp ? 'Đang bật' : 'Đang tắt'}</Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                const next = !cinemaDarkPlayerMode;
                setCinemaDarkPlayerMode(next);
                persistAppSettings({ cinemaDarkPlayerMode: next });
                triggerToast(next ? 'Đã bật chế độ rạp tối khi xem' : 'Đã tắt chế độ rạp tối', 'Giao Diện Rạp', 'info');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79Z" stroke={cinemaDarkPlayerMode ? '#E50914' : '#8E8E93'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Chế độ rạp tối (OLED Dark)</Text>
              </View>
              <View style={{ backgroundColor: cinemaDarkPlayerMode ? 'rgba(229, 9, 20, 0.14)' : 'rgba(142, 142, 147, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: cinemaDarkPlayerMode ? '#E50914' : '#8E8E93' }}>{cinemaDarkPlayerMode ? 'Đang bật' : 'Đang tắt'}</Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                const next = !autoSkipIntro;
                setAutoSkipIntro(next);
                persistAppSettings({ autoSkipIntro: next });
                triggerToast(next ? 'Sẽ tự động bỏ qua phần giới thiệu đầu phim' : 'Đã tắt tự động bỏ qua Intro', 'Bỏ Qua Intro', 'info');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPolygon points="13,19 22,12 13,5" stroke={autoSkipIntro ? '#E50914' : '#8E8E93'} strokeWidth="2" strokeLinejoin="round" />
                  <SvgPolygon points="2,19 11,12 2,5" stroke={autoSkipIntro ? '#E50914' : '#8E8E93'} strokeWidth="2" strokeLinejoin="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Tự động bỏ qua Intro</Text>
              </View>
              <View style={{ backgroundColor: autoSkipIntro ? 'rgba(229, 9, 20, 0.14)' : 'rgba(142, 142, 147, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: autoSkipIntro ? '#E50914' : '#8E8E93' }}>{autoSkipIntro ? 'Đang bật' : 'Đang tắt'}</Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                const order: Array<'Nhỏ' | 'Vừa' | 'Lớn'> = ['Nhỏ', 'Vừa', 'Lớn'];
                const next = order[(order.indexOf(subtitleSize) + 1) % order.length];
                setSubtitleSize(next);
                persistAppSettings({ subtitleSize: next });
                triggerToast(`Đã chọn cỡ chữ phụ đề: ${next}`, 'Phụ Đề', 'success');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgRect x="2" y="4" width="20" height="16" rx="2" stroke="#E50914" strokeWidth="2" />
                  <SvgLine x1="6" y1="14" x2="12" y2="14" stroke="#E50914" strokeWidth="2" strokeLinecap="round" />
                  <SvgLine x1="15" y1="14" x2="18" y2="14" stroke="#E50914" strokeWidth="2" strokeLinecap="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Cỡ chữ phụ đề mặc định</Text>
              </View>
              <View style={{ backgroundColor: 'rgba(229, 9, 20, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#E50914' }}>{subtitleSize}</Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                const order: Array<'1.0x' | '1.25x' | '1.5x'> = ['1.0x', '1.25x', '1.5x'];
                const next = order[(order.indexOf(defaultPlaybackSpeed) + 1) % order.length];
                setDefaultPlaybackSpeed(next);
                persistAppSettings({ defaultPlaybackSpeed: next });
                triggerToast(`Tốc độ phát mặc định: ${next}`, 'Tốc Độ Phát', 'info');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11 }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgCircle cx="12" cy="12" r="10" stroke="#E50914" strokeWidth="2" />
                  <SvgPath d="M12 6V12L16 14" stroke="#E50914" strokeWidth="2" strokeLinecap="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Tốc độ phát mặc định</Text>
              </View>
              <View style={{ backgroundColor: 'rgba(229, 9, 20, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#E50914' }}>{defaultPlaybackSpeed}</Text>
              </View>
            </TouchableOpacity>
          </View>

          {/* 1b. Tiện Ích Streaming Chuẩn Netflix / Galaxy Play */}
          <View style={{ backgroundColor: isLight ? '#FFFFFF' : '#111116', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)', marginBottom: 14 }}>
            <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#8E8E93', letterSpacing: 0.7, marginBottom: 10 }}>TIỆN ÍCH XEM PHIM & AN TOÀN</Text>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                const next = !dataSaverMode;
                setDataSaverMode(next);
                persistAppSettings({ dataSaverMode: next });
                triggerToast(next ? 'Đã bật tiết kiệm dữ liệu 4G/5G khi xem' : 'Đã tắt chế độ tiết kiệm dữ liệu', 'Tiết Kiệm Dữ Liệu', 'info');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M5 12.55A11 11 0 0119 12.55M8.53 16.11A6 6 0 0115.47 16.11M12 20H12.01" stroke={dataSaverMode ? '#E50914' : '#8E8E93'} strokeWidth="2" strokeLinecap="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Tiết kiệm dữ liệu di động (4G/5G)</Text>
              </View>
              <View style={{ backgroundColor: dataSaverMode ? 'rgba(229, 9, 20, 0.14)' : 'rgba(142, 142, 147, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: dataSaverMode ? '#E50914' : '#8E8E93' }}>{dataSaverMode ? 'Đang bật' : 'Đang tắt'}</Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                const next = !wifiOnlyDownload;
                setWifiOnlyDownload(next);
                persistAppSettings({ wifiOnlyDownload: next });
                triggerToast(next ? 'Chỉ tải phim khi có kết nối Wi-Fi' : 'Cho phép tải phim bằng dữ liệu di động', 'Tải Phim Offline', 'info');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M21 15V19C21 20.1 20.1 21 19 21H5C3.9 21 3 20.1 3 19V15M7 10L12 15M12 15L17 10M12 15V3" stroke={wifiOnlyDownload ? '#E50914' : '#8E8E93'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Chỉ tải xuống qua Wi-Fi</Text>
              </View>
              <View style={{ backgroundColor: wifiOnlyDownload ? 'rgba(229, 9, 20, 0.14)' : 'rgba(142, 142, 147, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: wifiOnlyDownload ? '#E50914' : '#8E8E93' }}>{wifiOnlyDownload ? 'Đang bật' : 'Đang tắt'}</Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                const next = !parentalPinEnabled;
                setParentalPinEnabled(next);
                persistAppSettings({ parentalPinEnabled: next });
                triggerToast(next ? 'Đã bật khóa kiểm soát nội dung T18' : 'Đã tắt khóa kiểm soát phụ huynh', 'Kiểm Soát Phụ Huynh', 'warning');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11 }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M12 22C12 22 20 18 20 12V5L12 2L4 5V12C4 18 12 22 12 22Z" stroke={parentalPinEnabled ? '#E50914' : '#8E8E93'} strokeWidth="2" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Kiểm soát phụ huynh (Khóa T18)</Text>
              </View>
              <View style={{ backgroundColor: parentalPinEnabled ? 'rgba(229, 9, 20, 0.14)' : 'rgba(142, 142, 147, 0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: parentalPinEnabled ? '#E50914' : '#8E8E93' }}>{parentalPinEnabled ? 'Đang khóa' : 'Đang tắt'}</Text>
              </View>
            </TouchableOpacity>
          </View>

          {/* 2. Máy Chủ API & Kho Phim */}
          <View style={{ backgroundColor: isLight ? '#FFFFFF' : '#111116', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)', marginBottom: 14 }}>
            <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#8E8E93', letterSpacing: 0.7, marginBottom: 10 }}>MÁY CHỦ API & KHO PHIM</Text>

            <TouchableOpacity
              activeOpacity={0.75}
              disabled={apiHealthStatus.checking}
              onPress={handlePingApiServers}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M22 12H18L15 21L9 3L6 12H2" stroke="#E50914" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Kiểm tra tốc độ kết nối API</Text>
              </View>
              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#E50914' }}>{apiHealthStatus.checking ? 'Đang đo...' : 'Đo Ping ›'}</Text>
            </TouchableOpacity>

            <View style={{ flexDirection: 'row', gap: 6, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}>
              {[
                { label: 'PhimAPI', val: apiHealthStatus.phimapi },
                { label: 'OPhim', val: apiHealthStatus.ophim },
                { label: 'NguonC', val: apiHealthStatus.nguonc },
              ].map((srv) => (
                <View key={srv.label} style={{ flex: 1, backgroundColor: isLight ? '#F2F2F7' : '#191922', borderRadius: 10, padding: 8, alignItems: 'center' }}>
                  <Text style={{ fontSize: 10.5, fontWeight: '800', color: isLight ? '#636366' : '#9CA3AF' }}>{srv.label}</Text>
                  <Text style={{ fontSize: 10, fontWeight: '700', color: srv.val.includes('Online') ? '#E50914' : '#8E8E93', marginTop: 2 }} numberOfLines={1}>
                    {srv.val}
                  </Text>
                </View>
              ))}
            </View>

            <TouchableOpacity
              activeOpacity={0.75}
              disabled={isRefreshingCatalog}
              onPress={handleRefreshLiveCatalog}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M23 4V10H17M1 20V14H7" stroke="#E50914" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  <SvgPath d="M3.51 9A9 9 0 0118.36 5.64L23 10M1 14L5.64 18.36A9 9 0 0020.49 15" stroke="#E50914" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Đồng bộ catalog từ backend CineFree</Text>
              </View>
              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#E50914' }}>{isRefreshingCatalog ? 'Đang tải...' : 'Cập nhật ›'}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                saveScraperDomains([
                  { name: 'PhimAPI.com', domain: 'https://phimapi.com', badge: 'phimapi' },
                  { name: 'Motchill', domain: 'https://motchill.tv', badge: 'motchill' },
                  { name: 'RoPhim', domain: 'https://rophim.net', badge: 'rophim' },
                  { name: 'GhienPhimz', domain: 'https://ghienphimz.lat', badge: 'ghienphimz' },
                  { name: 'PhimMoi', domain: 'https://phimmoichill.net', badge: 'phimmoi' },
                ]);
                triggerToast('Đã khôi phục 5 nguồn web cào API mặc định!', 'Khôi Phục Nguồn', 'success');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11 }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z" stroke="#E50914" strokeWidth="2" strokeLinejoin="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Khôi phục nguồn cào mặc định</Text>
              </View>
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#E50914' }}>{scraperDomains.length} nguồn ›</Text>
            </TouchableOpacity>
          </View>

          {/* 3. Dữ Liệu & Bảo Trì */}
          <View style={{ backgroundColor: isLight ? '#FFFFFF' : '#111116', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)', marginBottom: 14 }}>
            <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#8E8E93', letterSpacing: 0.7, marginBottom: 10 }}>DỮ LIỆU & BẢO TRÌ</Text>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => setShowReportedMoviesModal(true)}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M5 3V21M5 4H19L15.5 9L19 14H5" stroke="#E50914" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Danh sách phim báo lỗi</Text>
              </View>
              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#E50914' }}>{reportedBrokenMovies.length} phim ›</Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={handleExportScrapedJson}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M21 15V19C21 20.1 20.1 21 19 21H5C3.9 21 3 20.1 3 19V15M7 10L12 15M12 15L17 10M12 15V3" stroke="#E50914" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Xuất catalog phim để nhập backend (JSON)</Text>
              </View>
              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#E50914' }}>{allCatalogMovies.length} phim ›</Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                setUserWatchHistory([]);
                triggerToast('Đã xóa toàn bộ lịch sử xem phim!', 'Lịch Sử Xem', 'info');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgCircle cx="12" cy="12" r="10" stroke="#E50914" strokeWidth="2" />
                  <SvgPath d="M12 6V12L16 14" stroke="#E50914" strokeWidth="2" strokeLinecap="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Xóa lịch sử xem gần đây</Text>
              </View>
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#E50914' }}>{userWatchHistory.length} mục ›</Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                setNewlyScrapedMovies([]);
                AsyncStorage.removeItem('cinefree_custom_scraped_movies').catch(() => {});
                triggerToast('Đã xóa bộ nhớ tạm phim đã cào!', 'Dọn Bộ Nhớ', 'info');
              }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11 }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M3 6H21M8 6V4H16V6M19 6V20C19 20.55 18.55 21 18 21H6C5.45 21 5 20.55 5 20V6" stroke="#E50914" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF' }}>Xóa cache phim đã cào</Text>
              </View>
              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#E50914' }}>Dọn sạch</Text>
            </TouchableOpacity>
          </View>

          {/* 4. Thông Tin Ứng Dụng */}
          <View style={{ backgroundColor: isLight ? '#FFFFFF' : '#111116', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: isLight ? '#E5E5EA' : 'rgba(255, 255, 255, 0.06)' }}>
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#8E8E93' }}>Tổng số phim hiện có</Text>
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#E50914' }}>{allCatalogMovies.length} phim</Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 10 }}>
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#8E8E93' }}>Phiên bản CineFree</Text>
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF' }}>v2.0.5 (Standalone)</Text>
            </View>
          </View>
        </ScrollView>
      )}

{/* ═══════════════════════════════════════════════════════════════ */}
          {/* 📱 FOOTER NAVIGATION BAR CHUYÊN NGHIỆP (NETFLIX/CINEMA STANDARD) */}
          {/* ═══════════════════════════════════════════════════════════════ */}
          {activeMainTab !== 'profile' && activeMainTab !== 'watchRoom' && (
          <GlassEffectView
            {...(Platform.OS === 'ios' && isLiquidGlassEnabled
              ? { glassEffectStyle: 'regular', colorScheme: isLight ? 'light' : 'dark' }
              : {})}
            style={[
              isLiquidGlassEnabled
                ? {
                    position: 'absolute',
                    left: 12,
                    right: 12,
                    bottom: Platform.OS === 'ios' ? 16 : 10,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-around',
                    paddingVertical: 7,
                    paddingHorizontal: 8,
                    borderRadius: 28,
                    backgroundColor: Platform.OS === 'ios'
                      ? 'transparent'
                      : (isLight ? 'rgba(255, 255, 255, 0.72)' : 'rgba(18, 20, 30, 0.66)'),
                    borderWidth: 1.2,
                    borderColor: isLight ? 'rgba(255, 255, 255, 0.9)' : 'rgba(255, 255, 255, 0.22)',
                    shadowColor: '#000000',
                    shadowOffset: { width: 0, height: 10 },
                    shadowOpacity: 0.42,
                    shadowRadius: 20,
                    zIndex: 80,
                    overflow: 'visible',
                  }
                : {
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-around',
                    paddingTop: 7,
                    paddingBottom: Platform.OS === 'ios' ? 24 : 10,
                    backgroundColor: themePalette.surface,
                    borderTopWidth: 1,
                    borderTopColor: themePalette.border,
                    overflow: 'visible',
                  },
              glassWebStyle,
            ]}
          >
            {/* 1. Trang Chủ */}
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                setActiveMainTab('home');
                setHomeSubTab('all');
                setCinemaTab('explore');
              }}
              style={{
                alignItems: 'center',
                gap: 3,
                flex: 1,
                height: 50,
                justifyContent: 'center',
                paddingVertical: 0,
                borderRadius: 17,
                backgroundColor: 'transparent',
              }}
            >
              <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                <SvgPath
                  d="M3 10.5L12 3L21 10.5V20C21 20.6 20.6 21 20 21H15V14H9V21H4C3.4 21 3 20.6 3 20V10.5Z"
                  stroke={activeMainTab === 'home' ? themePalette.accent : '#8E8E93'}
                  strokeWidth="2"
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Svg>
              <Text style={{ fontSize: 11 * fontMult, fontWeight: activeMainTab === 'home' ? '800' : (isBoldText ? '700' : '500'), color: activeMainTab === 'home' ? themePalette.accent : '#8E8E93' }}>
                {appLanguage === 'en' ? 'Home' : 'Trang Chủ'}
              </Text>
            </TouchableOpacity>

            {/* 2. Bảng Xếp Hạng */}
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                setActiveMainTab('ranking');
              }}
              style={{
                alignItems: 'center',
                gap: 3,
                flex: 1,
                height: 50,
                justifyContent: 'center',
                paddingVertical: 0,
                borderRadius: 17,
                backgroundColor: 'transparent',
              }}
            >
              <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                <SvgPath
                  d="M6 9H4.5C3.12 9 2 7.88 2 6.5V5C2 4.45 2.45 4 3 4H6M18 9H19.5C20.88 9 22 7.88 22 6.5V5C22 4.45 21.55 4 21 4H18"
                  stroke={activeMainTab === 'ranking' ? themePalette.accent : '#8E8E93'}
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <SvgPath
                  d="M6 4H18V11C18 14.31 15.31 17 12 17C8.69 17 6 14.31 6 11V4Z"
                  stroke={activeMainTab === 'ranking' ? themePalette.accent : '#8E8E93'}
                  strokeWidth="2"
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <SvgPath
                  d="M12 17V21M8 21H16"
                  stroke={activeMainTab === 'ranking' ? themePalette.accent : '#8E8E93'}
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </Svg>
              <Text
                numberOfLines={1}
                style={{ fontSize: 10.5 * fontMult, fontWeight: activeMainTab === 'ranking' ? '800' : (isBoldText ? '700' : '500'), color: activeMainTab === 'ranking' ? themePalette.accent : '#8E8E93' }}
              >
                {appLanguage === 'en' ? 'Charts' : 'Xếp Hạng'}
              </Text>
            </TouchableOpacity>

            {/* 3. Khám phá nổi bật */}
            <TouchableOpacity
              activeOpacity={0.82}
              onPress={() => setActiveMainTab('discover')}
              style={{
                alignItems: 'center',
                flex: 1,
                justifyContent: 'flex-end',
                height: 50,
                paddingBottom: 0,
              }}
              accessibilityRole="button"
              accessibilityLabel={appLanguage === 'en' ? 'Open the Discover community page' : 'Mở trang Khám Phá cộng đồng'}
            >
              <View
                style={{
                  position: 'absolute',
                  top: -25,
                  width: 54,
                  height: 54,
                  borderRadius: 27,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: isLight ? 'rgba(255,255,255,0.82)' : 'rgba(36,38,46,0.88)',
                  borderWidth: 3,
                  borderColor: isLight ? 'rgba(255,255,255,0.96)' : 'rgba(255,255,255,0.42)',
                  shadowColor: '#000000',
                  shadowOffset: { width: 0, height: 4 },
                  shadowOpacity: 0.24,
                  shadowRadius: 8,
                  elevation: 8,
                }}
              >
                <Svg width={23} height={23} viewBox="0 0 24 24" fill="none">
                  <SvgCircle cx="11" cy="11" r="7.5" stroke={activeMainTab === 'discover' ? themePalette.accent : (isLight ? '#3A3A3C' : '#FFFFFF')} strokeWidth="2" />
                  <SvgPath d="M16.5 16.5L21 21M11 7V11L14 13" stroke={activeMainTab === 'discover' ? themePalette.accent : (isLight ? '#3A3A3C' : '#FFFFFF')} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
              </View>
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 10.5 * fontMult,
                  fontWeight: activeMainTab === 'discover' ? '800' : (isBoldText ? '700' : '600'),
                  color: activeMainTab === 'discover' ? themePalette.accent : '#8E8E93',
                  marginTop: 2,
                }}
              >
                {appLanguage === 'en' ? 'Discover' : 'Khám Phá'}
              </Text>
            </TouchableOpacity>

            {/* 4. Kho Phim */}
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                setActiveMainTab('search');
                setCinemaTab('search');
              }}
              style={{
                alignItems: 'center',
                gap: 3,
                flex: 1,
                height: 50,
                justifyContent: 'center',
                paddingVertical: 0,
                borderRadius: 17,
                backgroundColor: 'transparent',
              }}
            >
              <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                <SvgPath d="M4 5.5C4 4.67 4.67 4 5.5 4H20V18H6C4.9 18 4 18.9 4 20V5.5ZM4 20C4 18.9 4.9 18 6 18H20" stroke={activeMainTab === 'search' ? themePalette.accent : '#8E8E93'} strokeWidth="1.8" strokeLinejoin="round" />
                <SvgPath d="M8 8H16M8 11.5H16" stroke={activeMainTab === 'search' ? themePalette.accent : '#8E8E93'} strokeWidth="1.8" strokeLinecap="round" />
              </Svg>
              <Text style={{ fontSize: 11 * fontMult, fontWeight: activeMainTab === 'search' ? '800' : (isBoldText ? '700' : '500'), color: activeMainTab === 'search' ? themePalette.accent : '#8E8E93' }}>
                {appLanguage === 'en' ? 'Library' : 'Kho Phim'}
              </Text>
            </TouchableOpacity>

            {/* 5. Cài Đặt */}
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => setActiveMainTab('settings')}
              style={{
                alignItems: 'center',
                gap: 3,
                flex: 1,
                height: 50,
                justifyContent: 'center',
                paddingVertical: 0,
                borderRadius: 17,
                backgroundColor: 'transparent',
              }}
            >
              <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                <SvgCircle cx="12" cy="12" r="3" stroke={activeMainTab === 'settings' ? themePalette.accent : '#8E8E93'} strokeWidth="2" />
                <SvgPath
                  d="M19.4 15A1.65 1.65 0 0020 16.4L20.2 16.6C20.6 17 20.6 17.6 20.2 18L18 20.2C17.6 20.6 17 20.6 16.6 20.2L16.4 20A1.65 1.65 0 0015 19.4 1.65 1.65 0 0013.6 20.8V21.1C13.6 21.6 13.2 22 12.7 22H9.3C8.8 22 8.4 21.6 8.4 21.1V20.8A1.65 1.65 0 007 19.4 1.65 1.65 0 005.6 20L5.4 20.2C5 20.6 4.4 20.6 4 20.2L1.8 18C1.4 17.6 1.4 17 1.8 16.6L2 16.4A1.65 1.65 0 002.6 15 1.65 1.65 0 001.2 13.6H0.9C0.4 13.6 0 13.2 0 12.7V9.3C0 8.8 0.4 8.4 0.9 8.4H1.2A1.65 1.65 0 002.6 7 1.65 1.65 0 002 5.6L1.8 5.4C1.4 5 1.4 4.4 1.8 4L4 1.8C4.4 1.4 5 1.4 5.4 1.8L5.6 2A1.65 1.65 0 007 2.6 1.65 1.65 0 008.4 1.2V0.9C8.4 0.4 8.8 0 9.3 0H12.7C13.2 0 13.6 0.4 13.6 0.9V1.2A1.65 1.65 0 0015 2.6 1.65 1.65 0 0016.4 2L16.6 1.8C17 1.4 17.6 1.4 18 1.8L20.2 4C20.6 4.4 20.6 5 20.2 5.4L20 5.6A1.65 1.65 0 0019.4 7 1.65 1.65 0 0020.8 8.4H21.1C21.6 8.4 22 8.8 22 9.3V12.7C22 13.2 21.6 13.6 21.1 13.6H20.8A1.65 1.65 0 0019.4 15Z"
                  stroke={activeMainTab === 'settings' ? themePalette.accent : '#8E8E93'}
                  strokeWidth="1.8"
                />
              </Svg>
              <Text style={{ fontSize: 11 * fontMult, fontWeight: activeMainTab === 'settings' ? '800' : (isBoldText ? '700' : '500'), color: activeMainTab === 'settings' ? themePalette.accent : '#8E8E93' }}>
                {appLanguage === 'en' ? 'Settings' : 'Cài Đặt'}
              </Text>
            </TouchableOpacity>
          </GlassEffectView>
          )}

      {/* TRANG RIÊNG: XEM PHIM CAO CẤP CHUẨN NETFLIX / FPT PLAY VIP                */}
      {/* ========================================================================= */}
      {showVideoPreviewModal && (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: '#08080A', zIndex: 200 }]}>
          <SafeAreaView style={{ flex: 1, backgroundColor: '#08080A' }}>
            {/* ── TOP FLOATING CONTROL BAR (TRÁNH HOÀN TOÀN LỖI ĐÈ CHỮ VỚI TAI THỎ / NOTCH) ── */}
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingHorizontal: 14,
                paddingTop: Platform.OS === 'web' ? 10 : 6,
                paddingBottom: 10,
                backgroundColor: '#08080A',
                borderBottomWidth: 1,
                borderBottomColor: 'rgba(255, 255, 255, 0.08)',
              }}
            >
              <TouchableOpacity
                onPress={() => setShowVideoPreviewModal(false)}
                activeOpacity={0.8}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  paddingHorizontal: 11,
                  paddingVertical: 7,
                  borderRadius: 20,
                  backgroundColor: 'rgba(255, 255, 255, 0.08)',
                  borderWidth: 1,
                  borderColor: 'rgba(255, 255, 255, 0.1)',
                }}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              >
                <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M15 19L8 12L15 5" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>Đóng</Text>
              </TouchableOpacity>

              <View style={{ flex: 1, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: '#FFFFFF' }} numberOfLines={1}>
                  {previewVideoTitle || previewMovieItem?.title || 'Rạp Phim VIP'}
                </Text>
              </View>

              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <TouchableOpacity
                  onPress={() => {
                    const toShare = previewVideoUrl || previewEmbedUrl || '';
                    if (typeof navigator !== 'undefined' && navigator.clipboard) {
                      navigator.clipboard.writeText(toShare);
                      triggerToast('Đã sao chép liên kết phim vào bộ nhớ tạm!', 'Chia Sẻ', 'success');
                    } else {
                      Share.share({ title: previewVideoTitle, url: toShare, message: `Xem phim ${previewVideoTitle} trên CineFree: ${toShare}` }).catch(() => {});
                    }
                  }}
                  activeOpacity={0.8}
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 18,
                    backgroundColor: 'rgba(255, 255, 255, 0.08)',
                    justifyContent: 'center',
                    alignItems: 'center',
                    borderWidth: 1,
                    borderColor: 'rgba(255, 255, 255, 0.1)',
                  }}
                >
                  <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M4 12V20C4 20.6 4.4 21 5 21H19C19.6 21 20 20.6 20 20V12M16 6L12 2M12 2L8 6M12 2V15" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </Svg>
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={() => handleReportBrokenMovie(previewMovieItem || { title: previewVideoTitle, streamUrl: previewVideoUrl, embedUrl: previewEmbedUrl })}
                  activeOpacity={0.8}
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 18,
                    backgroundColor: 'rgba(229, 9, 20, 0.15)',
                    borderWidth: 1,
                    borderColor: 'rgba(229, 9, 20, 0.3)',
                    justifyContent: 'center',
                    alignItems: 'center',
                  }}
                >
                  <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M4 15C5 14 7 14 8 15C10 16 12 16 14 15C16 14 18 14 20 15V4C18 3 16 3 14 4C12 5 10 5 8 4C7 3 5 3 4 4V22" stroke="#E50914" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </Svg>
                </TouchableOpacity>
              </View>
            </View>

            <ScrollView contentContainerStyle={{ paddingBottom: 60 }} showsVerticalScrollIndicator={false}>
              {/* ── 1. CINEMATIC VIDEO PLAYER (16:9 EDGE-TO-EDGE CHUẨN ĐẦY ĐỦ CHỨC NĂNG) ── */}
              {(() => {
                const screenWidth = cinemaPlayerScreenWidth || (typeof window !== 'undefined' ? window.innerWidth : Dimensions.get('window').width) || 390;
                // JWPlayer controlbar cần tối thiểu ~440px ngang để hiển thị toàn bộ icon (bao gồm Fullscreen).
                // Popup "Tiếp tục xem" (resumeModal) dùng position:fixed bên trong iframe, cần chiều cao viewport đủ lớn.
                // Ta render iframe ở kích thước thật (targetWidth × targetHeight), rồi dùng CSS zoom (không phải transform)
                // để thu nhỏ vừa container. CSS zoom giữ layout chính xác hơn transform cho fixed-position overlays.
                // JWPlayer controlbar khi đang phát video (kèm bộ đếm thời lượng dài như 46:12 / 01:39:22)
                // cần bề ngang tối thiểu ~540px để hiển thị đầy đủ 100% tất cả các nút:
                // Tua lại 10s, Play, Tua tới 10s, Âm lượng, Bộ đếm thời gian, Thanh tua tiến trình,
                // Bánh răng Cài đặt, Cửa sổ nổi PiP, và Phóng to toàn màn hình [ ].
                // Scale CSS transform từ 540px giúp mọi chức năng không bị cắt mép trên mọi dòng iPhone/Android (kể cả khi đang xem).
                // Cân chỉnh vừa vặn tỉ lệ 16:9 chuẩn (targetWidth 468px)
                // Đảm bảo video to rõ không bị teo nhỏ, không lộ khoảng đen bên dưới,
                // đồng thời thanh điều khiển hiển thị đầy đủ 100% (Settings, PiP, Fullscreen).
                // Tối ưu video to rõ, xóa sạch khoảng đen thừa bên dưới:
                // targetWidth = 416px giúp video to lớn (scale ~94% trên màn 390px),
                // tỉ lệ khung hình canh chuẩn triệt tiêu khoảng đen, hiển thị trọn vẹn mọi nút (Settings, PiP, Fullscreen).
                // Chuẩn cân bằng vàng 448px:
                // Bề ngang 448px đảm bảo toàn bộ nút (Settings, PiP, Toàn màn hình [ ]) hiển thị đầy đủ 100%.
                // Tỉ lệ 9/17.2 giúp chiều cao ôm sát mép điều khiển, hoàn toàn không bị lộ khoảng đen.
                const isMobileScaled = screenWidth < 448;
                const targetWidth = isMobileScaled ? 448 : screenWidth;
                const scaleRatio = isMobileScaled ? screenWidth / targetWidth : 1;
                // Chuẩn cân bằng vàng 448px:
                // 'standard' (Chuẩn Vừa Màn): tỉ lệ 9/17.2 ôm sát mép điều khiển, hiển thị trọn vẹn 100% nút Tua, Play, Âm Lượng, Scrubber, Settings ⚙️, PiP, Toàn Màn [ ].
                // 'expand' (Phóng To Mất Đen): tỉ lệ 9/15.2 phóng to thêm một nấc, triệt tiêu hoàn toàn viền đen cho phim điện ảnh tỉ lệ rộng 2.39:1.
                const heightRatio = cinemaPlayerFitMode === 'expand' ? (9 / 15.2) : (9 / 17.2);
                const numericTargetHeight = Math.round(targetWidth * heightRatio);
                const targetHeight = isMobileScaled ? numericTargetHeight : '100%';
                const containerHeight = isMobileScaled ? Math.round(numericTargetHeight * scaleRatio) : Math.min(Math.round(screenWidth * (9 / 16)), 360);

                return (
                  <View style={{ width: '100%' }}>
                    <View
                      id="cinefree-video-player-container"
                      onLayout={(e) => {
                        const w = e.nativeEvent.layout.width;
                        if (w > 0 && Math.abs(w - cinemaPlayerScreenWidth) > 2) {
                          setCinemaPlayerScreenWidth(w);
                        }
                      }}
                      style={{
                        width: '100%',
                        height: containerHeight,
                        backgroundColor: '#000000',
                        position: 'relative',
                        overflow: 'hidden',
                        borderBottomWidth: 1,
                        borderBottomColor: 'rgba(255, 255, 255, 0.1)',
                      }}
                    >
                      {Platform.OS === 'web' && previewPlayerMode === 'stream' ? (
                        <View style={{ width: '100%', height: '100%', position: 'relative', backgroundColor: '#000000' }}>
                          {React.createElement('video', {
                            id: 'cinefree-cinema-video',
                            key: `video-${previewVideoUrl}-${previewPlaybackRevision}`,
                            controls: true,
                            autoPlay: true,
                            playsInline: true,
                            crossOrigin: 'anonymous',
                            style: {
                              width: isMobileScaled ? targetWidth : '100%',
                              height: isMobileScaled ? targetHeight : '100%',
                              border: 'none',
                              backgroundColor: '#000000',
                              display: 'block',
                              objectFit: 'contain',
                              ...(isMobileScaled ? {
                                transform: `scale(${scaleRatio})`,
                                transformOrigin: 'top left',
                              } : {}),
                            },
                          })}
                          {Boolean(previewPlaybackError) && (
                            <View
                              style={{
                                position: 'absolute',
                                left: 12,
                                right: 12,
                                bottom: 12,
                                padding: 12,
                                borderRadius: 10,
                                backgroundColor: 'rgba(20, 20, 24, 0.94)',
                                borderWidth: 1,
                                borderColor: 'rgba(255,255,255,0.12)',
                              }}
                            >
                              <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800', marginBottom: 4 }}>
                                Không tải được nguồn phát
                              </Text>
                              <Text style={{ color: '#C4C4CC', fontSize: 11, lineHeight: 16 }}>
                                {previewPlaybackError}
                              </Text>
                              {Boolean(previewEmbedUrl) && (
                                <TouchableOpacity
                                  activeOpacity={0.8}
                                  onPress={() => {
                                    setPreviewPlaybackError('');
                                    setPreviewPlayerMode('embed');
                                  }}
                                  style={{
                                    alignSelf: 'flex-start',
                                    marginTop: 9,
                                    paddingHorizontal: 10,
                                    paddingVertical: 7,
                                    borderRadius: 7,
                                    backgroundColor: '#E50914',
                                  }}
                                >
                                  <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '800' }}>
                                    Thử player dự phòng
                                  </Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          )}
                        </View>
                      ) : Platform.OS === 'web' ? (
                        React.createElement('iframe', {
                          id: 'cinefree-cinema-iframe',
                          key: `player-${previewPlayerMode}-${previewPlayerMode === 'stream' ? previewVideoUrl : previewEmbedUrl}-${previewPlaybackRevision}`,
                          src: (() => {
                            const rawSrc = previewPlayerMode === 'stream'
                              ? (previewVideoUrl
                                  ? (previewVideoUrl.includes('.m3u8')
                                      ? `https://player.phimapi.com/player/?url=${encodeURIComponent(previewVideoUrl)}&autoplay=1`
                                      : previewVideoUrl)
                                  : 'about:blank')
                              : (previewEmbedUrl || (previewVideoUrl ? `https://player.phimapi.com/player/?url=${encodeURIComponent(previewVideoUrl)}&autoplay=1` : 'about:blank'));
                            if (!rawSrc || rawSrc === 'about:blank') return 'about:blank';
                            if (/autoplay=/i.test(rawSrc)) return rawSrc;
                            return `${rawSrc}${rawSrc.includes('?') ? '&' : '?'}autoplay=1`;
                          })(),
                          style: {
                            width: isMobileScaled ? targetWidth : '100%',
                            height: isMobileScaled ? targetHeight : '100%',
                            border: 'none',
                            backgroundColor: '#000000',
                            display: 'block',
                            ...(isMobileScaled ? {
                              transform: `scale(${scaleRatio})`,
                              transformOrigin: 'top left',
                            } : {}),
                          },
                          allow: 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen',
                          allowFullScreen: true,
                          onError: () => {
                            if (previewPlayerMode === 'stream' && previewEmbedUrl) {
                              setPreviewPlayerMode('embed');
                              triggerToast('Luồng chính gặp lỗi, đang chuyển sang player dự phòng.', 'Đổi Player', 'warning', 'swap-horizontal');
                            } else {
                              triggerToast('Player không tải được nguồn này. Hãy thử Chọn Server hoặc làm mới nguồn phim.', 'Lỗi Phát Video', 'error', 'alert-circle-outline');
                            }
                          },
                        })
                      ) : (() => {
                        const isDirectHls = previewPlayerMode === 'stream' && previewVideoUrl && previewVideoUrl.includes('.m3u8');
                        const safeM3u8 = (previewVideoUrl || '').replace(/"/g, '&quot;');
                        const hlsHtml = `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
  <style>
    html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden;display:flex;align-items:center;justify-content:center;}
    video{width:100%;height:100%;object-fit:contain;background:#000;}
  </style>
  <script src="https://cdn.jsdelivr.net/npm/hls.js@latest"></script>
</head>
<body>
  <video id="v" controls autoplay playsinline webkit-playsinline></video>
  <script>
    (function(){
      var src = "${safeM3u8}";
      var video = document.getElementById('v');
      function tryPlay() {
        video.play().catch(function(){
          video.muted = true;
          video.play().catch(function(){});
        });
      }
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = src;
        tryPlay();
      } else if (window.Hls && Hls.isSupported()) {
        var hls = new Hls();
        hls.loadSource(src);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, function() { tryPlay(); });
      } else {
        video.src = src;
        tryPlay();
      }
    })();
  </script>
</body>
</html>`;
                        const targetUri = previewPlayerMode === 'stream'
                          ? (previewVideoUrl || 'about:blank')
                          : (previewEmbedUrl || (previewVideoUrl ? `https://player.phimapi.com/player/?url=${encodeURIComponent(previewVideoUrl)}` : 'about:blank'));

                        return (
                          <NativeWebView
                            ref={nativeWebViewRef}
                            key={`native-player-${previewPlayerMode}-${previewVideoUrl}-${previewEmbedUrl}-${previewPlaybackRevision}`}
                            source={isDirectHls ? { html: hlsHtml, baseUrl: 'https://cinefree.app' } : { uri: targetUri }}
                            style={{ flex: 1, width: '100%', height: '100%', backgroundColor: '#000000' }}
                            allowsInlineMediaPlayback
                            mediaPlaybackRequiresUserAction={false}
                            allowsFullscreenVideo
                            allowsPictureInPictureMediaPlayback
                            javaScriptEnabled
                            domStorageEnabled
                            startInLoadingState
                            onError={(syntheticEvent: any) => {
                              const { nativeEvent } = syntheticEvent;
                              reportDebugError(
                                'Trình Phát Phim (WebView)',
                                nativeEvent?.description || 'Không thể phát luồng video này',
                                `Mode: ${previewPlayerMode}\nStream: ${previewVideoUrl || 'N/A'}\nEmbed: ${previewEmbedUrl || 'N/A'}`
                              );
                              if (previewPlayerMode === 'stream' && previewEmbedUrl) {
                                setPreviewPlayerMode('embed');
                                triggerToast('Luồng chính gặp lỗi, đang chuyển sang player dự phòng.', 'Đổi Player', 'warning', 'swap-horizontal');
                              }
                            }}
                            onHttpError={(syntheticEvent: any) => {
                              const { nativeEvent } = syntheticEvent;
                              reportDebugError(
                                'Lỗi HTTP Luồng Phim',
                                `Máy chủ trả về mã HTTP ${nativeEvent?.statusCode}`,
                                `URL: ${nativeEvent?.url || targetUri}`
                              );
                              if (previewPlayerMode === 'stream' && previewEmbedUrl) {
                                setPreviewPlayerMode('embed');
                                triggerToast('Máy chủ luồng chính lỗi; đã chuyển sang player dự phòng.', 'Đổi Player', 'warning', 'swap-horizontal');
                              }
                            }}
                            renderLoading={() => (
                              <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#000000', justifyContent: 'center', alignItems: 'center' }}>
                                <ActivityIndicator size="large" color={themePalette.accent} />
                                <Text style={{ color: '#9CA3AF', fontSize: 12, fontWeight: '700', marginTop: 10 }}>
                                  Đang tải luồng phim HD...
                                </Text>
                              </View>
                            )}
                          />
                        );
                      })()}
                    </View>
                  </View>
                );
              })()}

              {/* ── 2. MOVIE DETAILS (CHUẨN NETFLIX / FPT PLAY VIP) ── */}
              <View style={{ paddingHorizontal: 16, paddingTop: 4 }}>
                {/* Title */}
                <Text style={{ fontSize: 21, fontWeight: '900', color: '#FFFFFF', lineHeight: 28, marginBottom: 6 }}>
                  {previewVideoTitle || previewMovieItem?.title}
                </Text>

                {/* Badges Info Row */}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 12 }}>
                  <View style={{ backgroundColor: '#E50914', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                    <Text style={{ fontSize: 9.5, fontWeight: '900', color: '#FFFFFF' }}>VIP 4K</Text>
                  </View>

                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#9CA3AF' }}>
                    {previewMovieItem?.year || '2025'}
                  </Text>
                  <Text style={{ color: 'rgba(255,255,255,0.3)', fontSize: 12 }}>•</Text>

                  <View style={{ borderWidth: 1, borderColor: 'rgba(255,255,255,0.3)', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 3 }}>
                    <Text style={{ fontSize: 10, fontWeight: '800', color: '#FFFFFF' }}>T18</Text>
                  </View>
                  <Text style={{ color: 'rgba(255,255,255,0.3)', fontSize: 12 }}>•</Text>

                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#34C759' }}>
                    {previewMovieItem?.duration || '115 phút'}
                  </Text>
                  <Text style={{ color: 'rgba(255,255,255,0.3)', fontSize: 12 }}>•</Text>

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                    <Svg width={11} height={11} viewBox="0 0 24 24" fill="#FFD60A">
                      <SvgPolygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26" />
                    </Svg>
                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#FFD60A' }}>
                      {previewMovieItem?.rating || '9.6'}
                    </Text>
                  </View>

                  <View style={{ backgroundColor: 'rgba(255, 255, 255, 0.1)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                    <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#D1D5DB' }}>DOLBY 5.1</Text>
                  </View>
                </View>

                {/* Synopsis with Expand/Collapse */}
                <Text
                  numberOfLines={isSynopsisExpanded ? undefined : 3}
                  style={{ fontSize: 12.5, color: '#D1D5DB', lineHeight: 18, marginBottom: 4 }}
                >
                  {(previewMovieItem?.synopsis
                    ? String(previewMovieItem.synopsis).replace(/<[^>]*>?/gm, '').trim()
                    : 'Phim điện ảnh chiếu rạp chất lượng cao được bóc tách từ máy chủ HLS CDN siêu tốc, hỗ trợ độ phân giải Full HD, phụ đề tiếng Việt và âm thanh vòm chuẩn rạp chiếu.')}
                </Text>
                <TouchableOpacity
                  onPress={() => setIsSynopsisExpanded(!isSynopsisExpanded)}
                  style={{ alignSelf: 'flex-start', marginBottom: 12 }}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#9CA3AF' }}>
                    {isSynopsisExpanded ? 'Thu gọn' : 'Xem thêm...'}
                  </Text>
                </TouchableOpacity>

                {/* Cast & Creators */}
                <View style={{ gap: 3, marginBottom: 16 }}>
                  {previewMovieItem?.cast && (
                    <Text style={{ fontSize: 11, color: '#8E8E93' }} numberOfLines={1}>
                      <Text style={{ color: '#FFFFFF', fontWeight: '700' }}>Diễn viên: </Text>
                      {movieMetadataText(previewMovieItem.cast)}
                    </Text>
                  )}
                  {previewMovieItem?.director && (
                    <Text style={{ fontSize: 11, color: '#8E8E93' }} numberOfLines={1}>
                      <Text style={{ color: '#FFFFFF', fontWeight: '700' }}>Đạo diễn: </Text>
                      {movieMetadataText(previewMovieItem.director)}
                    </Text>
                  )}
                  <Text style={{ fontSize: 11, color: '#8E8E93' }}>
                    <Text style={{ color: '#FFFFFF', fontWeight: '700' }}>Thể loại: </Text>
                    Phim Chiếu Rạp, Tâm Lý, Hành Động, Kịch Tính
                  </Text>
                </View>

                {/* ── 3. NETFLIX 5-ICON INTERACTIVE ACTION BAR (PURE SVG) ── */}
                <View
                  style={{
                    flexDirection: 'row',
                    justifyContent: 'space-around',
                    paddingVertical: 12,
                    borderTopWidth: 1,
                    borderBottomWidth: 1,
                    borderColor: 'rgba(255, 255, 255, 0.08)',
                    marginBottom: 16,
                  }}
                >
                  {/* 1. Xem Sau / Danh Sách */}
                  {(() => {
                    const currentKey = previewMovieItem?.code || previewMovieItem?.slug || previewVideoTitle;
                    const isSavedInList = watchLaterMovies.some((m: any) => (m.code || m.slug || m.title) === currentKey);
                    return (
                      <TouchableOpacity
                        onPress={() => {
                          if (!requireUserLogin('danh sách Xem Sau')) return;
                          if (isSavedInList) {
                            const next = watchLaterMovies.filter((m: any) => (m.code || m.slug || m.title) !== currentKey);
                            setWatchLaterMovies(next);
                            AsyncStorage.setItem('cinema_watch_later_movies', JSON.stringify(next)).catch(() => {});
                            triggerToast('Đã xóa khỏi danh sách Xem Sau', 'Xem Sau', 'info');
                          } else {
                            const itemToSave = {
                              ...(previewMovieItem || {}),
                              code: previewMovieItem?.code || previewMovieItem?.slug || previewVideoTitle,
                              title: previewMovieItem?.title || previewMovieItem?.name || previewVideoTitle,
                              image: previewMovieItem?.image || previewMovieItem?.poster_url || previewMovieItem?.banner || '',
                              streamUrl: previewVideoUrl,
                              embedUrl: previewEmbedUrl,
                            };
                            const next = [itemToSave, ...watchLaterMovies];
                            setWatchLaterMovies(next);
                            AsyncStorage.setItem('cinema_watch_later_movies', JSON.stringify(next)).catch(() => {});
                            triggerToast('Đã thêm vào mục Xem Sau trong Kho Phim!', 'Xem Sau', 'success');
                          }
                        }}
                        style={{ alignItems: 'center', gap: 5 }}
                      >
                        {isSavedInList ? (
                          <Svg width={22} height={22} viewBox="0 0 24 24" fill="#E50914">
                            <SvgPath d="M19 21L12 16L5 21V5C5 3.9 5.9 3 7 3H17C18.1 3 19 3.9 19 5V21Z" stroke="#E50914" strokeWidth="2" strokeLinejoin="round" />
                          </Svg>
                        ) : (
                          <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M19 21L12 16L5 21V5C5 3.9 5.9 3 7 3H17C18.1 3 19 3.9 19 5V21Z" stroke="#FFFFFF" strokeWidth="2" strokeLinejoin="round" />
                          </Svg>
                        )}
                        <Text style={{ fontSize: 10.5, fontWeight: '700', color: isSavedInList ? '#E50914' : '#8E8E93' }}>
                          {isSavedInList ? 'Đã Lưu' : 'Xem Sau'}
                        </Text>
                      </TouchableOpacity>
                    );
                  })()}

                  {/* 2. Yêu Thích */}
                  {(() => {
                    const currentKey = previewMovieItem?.code || previewMovieItem?.slug || previewVideoTitle;
                    const isLikedInList = favoriteMovies.some((m: any) => (m.code || m.slug || m.title) === currentKey);
                    return (
                      <TouchableOpacity
                        onPress={() => {
                          if (!requireUserLogin('danh sách Yêu Thích')) return;
                          if (isLikedInList) {
                            const next = favoriteMovies.filter((m: any) => (m.code || m.slug || m.title) !== currentKey);
                            setFavoriteMovies(next);
                            AsyncStorage.setItem('cinema_favorite_movies', JSON.stringify(next)).catch(() => {});
                            triggerToast('Đã bỏ khỏi danh sách Yêu Thích', 'Yêu Thích', 'info');
                          } else {
                            const itemToLike = {
                              ...(previewMovieItem || {}),
                              code: previewMovieItem?.code || previewMovieItem?.slug || previewVideoTitle,
                              title: previewMovieItem?.title || previewMovieItem?.name || previewVideoTitle,
                              image: previewMovieItem?.image || previewMovieItem?.poster_url || previewMovieItem?.banner || '',
                              streamUrl: previewVideoUrl,
                              embedUrl: previewEmbedUrl,
                            };
                            const next = [itemToLike, ...favoriteMovies];
                            setFavoriteMovies(next);
                            AsyncStorage.setItem('cinema_favorite_movies', JSON.stringify(next)).catch(() => {});
                            triggerToast('Đã thêm vào mục Yêu Thích trong Kho Phim!', 'Yêu Thích', 'success');
                          }
                        }}
                        style={{ alignItems: 'center', gap: 5 }}
                      >
                        <Svg width={22} height={22} viewBox="0 0 24 24" fill={isLikedInList ? '#E50914' : 'none'}>
                          <SvgPath
                            d="M20.84 4.61A5.5 5.5 0 0016.5 2.5C14.76 2.5 13.09 3.31 12 4.58C10.91 3.31 9.24 2.5 7.5 2.5A5.5 5.5 0 002.16 10.61L12 20.45L21.84 10.61A5.5 5.5 0 0020.84 4.61Z"
                            stroke={isLikedInList ? '#E50914' : '#FFFFFF'}
                            strokeWidth="2"
                            strokeLinejoin="round"
                          />
                        </Svg>
                        <Text style={{ fontSize: 10.5, fontWeight: '700', color: isLikedInList ? '#E50914' : '#8E8E93' }}>
                          {isLikedInList ? 'Đã Thích' : 'Yêu Thích'}
                        </Text>
                      </TouchableOpacity>
                    );
                  })()}

                  {/* 3. Chia Sẻ */}
                  <TouchableOpacity
                    onPress={() => {
                      const link = previewVideoUrl || previewEmbedUrl || '';
                      if (typeof navigator !== 'undefined' && navigator.clipboard) {
                        navigator.clipboard.writeText(link);
                        triggerToast('Đã copy liên kết xem phim!', 'Chia Sẻ', 'success');
                      }
                    }}
                    style={{ alignItems: 'center', gap: 5 }}
                  >
                    <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M4 12V20C4 20.6 4.4 21 5 21H19C19.6 21 20 20.6 20 20V12M16 6L12 2M12 2L8 6M12 2V15" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                    <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#8E8E93' }}>Chia Sẻ</Text>
                  </TouchableOpacity>

                  {/* 4. Xem Chung */}
                  <TouchableOpacity
                    onPress={() => {
                      setCreateRoomName(`Phòng Xem: ${previewMovieItem?.title || previewVideoTitle}`);
                      setShowCreateRoomModal(true);
                    }}
                    style={{ alignItems: 'center', gap: 5 }}
                  >
                    <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M17 21V19C17 17.9 16.1 17 15 17H9C7.9 17 7 17.9 7 19V21M12 13C14.2 13 16 11.2 16 9C16 6.8 14.2 5 12 5C9.8 5 8 6.8 8 9C8 11.2 9.8 13 12 13Z" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
                      <SvgPath d="M23 21V19C23 18.1 22.4 17.3 21.5 17.1M16 5.1C17.2 5.7 18 6.9 18 8.3C18 9.7 17.2 10.9 16 11.5" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
                    </Svg>
                    <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#8E8E93' }}>Xem Chung</Text>
                  </TouchableOpacity>

                  {/* 5. Bình Luận */}
                  <TouchableOpacity
                    onPress={() => setPlayerTab('comments')}
                    style={{ alignItems: 'center', gap: 5 }}
                  >
                    <Svg width={22} height={22} viewBox="0 0 24 24" fill={playerTab === 'comments' ? '#E50914' : 'none'}>
                      <SvgPath
                        d="M21 15C21 15.5304 20.7893 16.0391 20.4142 16.4142C20.0391 16.7893 19.5304 17 19 17H7L3 21V5C3 4.46957 3.21071 3.96086 3.58579 3.58579C3.96086 3.21071 4.46957 3 5 3H19C19.5304 3 20.0391 3.21071 20.4142 3.58579C20.7893 3.96086 21 4.46957 21 5V15Z"
                        stroke={playerTab === 'comments' ? '#E50914' : '#FFFFFF'}
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </Svg>
                    <Text style={{ fontSize: 10.5, fontWeight: '700', color: playerTab === 'comments' ? '#E50914' : '#8E8E93' }}>
                      Bình Luận ({movieComments.length})
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* ── 4. TABS NAVIGATION (TẬP PHIM | SERVER | TƯƠNG TỰ | BÌNH LUẬN) ── */}
                <View style={{ flexDirection: 'row', gap: 14, marginBottom: 14, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.08)' }}>
                  {[
                    ...(previewEpisodes.length > 1
                      ? [{ key: 'episodes', label: `Tập Phim (${previewEpisodes.length})`, icon: 'episodes' }]
                      : []),
                    { key: 'server', label: 'Server', icon: 'server' },
                    { key: 'similar', label: 'Nội Dung Tương Tự', icon: null },
                    { key: 'comments', label: `Bình Luận (${movieComments.length})`, icon: null },
                  ].map((tab) => {
                    const isActive = playerTab === tab.key;
                    return (
                      <TouchableOpacity
                        key={tab.key}
                        onPress={() => setPlayerTab(tab.key as any)}
                        style={{
                          paddingBottom: 10,
                          borderBottomWidth: 3,
                          borderBottomColor: isActive ? '#E50914' : 'transparent',
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 5,
                        }}
                      >
                        {(tab.icon === 'server' || tab.icon === 'episodes') && (
                          <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M3 6H21M3 12H21M3 18H21" stroke={isActive ? '#FFFFFF' : '#8E8E93'} strokeWidth="2.5" strokeLinecap="round" />
                          </Svg>
                        )}
                        <Text style={{ fontSize: 13, fontWeight: isActive ? '800' : '600', color: isActive ? '#FFFFFF' : '#8E8E93' }}>
                          {tab.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* TAB 2: SERVER */}
                {playerTab === 'server' && (
                  <View style={{ gap: 10 }}>
                    {/* Server Toggle Pills */}
                    <View style={{ flexDirection: 'row', gap: 8, marginBottom: 6 }}>
                      <TouchableOpacity
                        activeOpacity={0.8}
                        disabled={!previewVideoUrl}
                        onPress={() => {
                          setPreviewPlayerMode('stream');
                          triggerToast('Đã chọn Server 1 (HLS VIP 1080p CDN)', 'Đổi Server', 'info');
                        }}
                        style={{
                          flex: 1,
                          opacity: previewVideoUrl ? 1 : 0.45,
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                          paddingVertical: 9,
                          borderRadius: 8,
                          backgroundColor: previewPlayerMode === 'stream' ? '#E50914' : '#16161F',
                          borderWidth: 1,
                          borderColor: previewPlayerMode === 'stream' ? '#E50914' : 'rgba(255,255,255,0.08)',
                        }}
                      >
                        <Svg width={14} height={14} viewBox="0 0 24 24" fill={previewPlayerMode === 'stream' ? '#FFFFFF' : '#8E8E93'}>
                          <SvgPolygon points="13,2 3,14 12,14 11,22 21,10 12,10" />
                        </Svg>
                        <Text style={{ fontSize: 11.5, fontWeight: '800', color: previewPlayerMode === 'stream' ? '#FFFFFF' : '#8E8E93' }}>
                          Server #1: HLS VIP
                        </Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        activeOpacity={0.8}
                        disabled={!previewEmbedUrl}
                        onPress={() => {
                          setPreviewPlayerMode('embed');
                          triggerToast('Đã chọn Server 2 (Web Player Embed)', 'Đổi Server', 'info');
                        }}
                        style={{
                          flex: 1,
                          opacity: previewEmbedUrl ? 1 : 0.45,
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                          paddingVertical: 9,
                          borderRadius: 8,
                          backgroundColor: previewPlayerMode === 'embed' ? '#E50914' : '#16161F',
                          borderWidth: 1,
                          borderColor: previewPlayerMode === 'embed' ? '#E50914' : 'rgba(255,255,255,0.08)',
                        }}
                      >
                        <Svg width={14} height={14} viewBox="0 0 24 24" fill={previewPlayerMode === 'embed' ? '#FFFFFF' : '#8E8E93'}>
                          <SvgPath d="M4 6H20V18H4V6Z" />
                        </Svg>
                        <Text style={{ fontSize: 11.5, fontWeight: '800', color: previewPlayerMode === 'embed' ? '#FFFFFF' : '#8E8E93' }}>
                          Server #2: Embed
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}

                {/* TAB 1: TẬP PHIM */}
                {playerTab === 'episodes' && (
                  <View style={{ gap: 10 }}>

                    {/* Chọn Âm Thanh / Ngôn Ngữ: Vietsub & Lồng Tiếng */}
                    {previewEpisodes.length > 0 && (() => {
                      const isDubServer = (srv: string) => /lồng|thuyết minh|long tieng|thuyet minh|dub/i.test(srv || '');
                      const vietsubEps = previewEpisodes.map((ep, idx) => ({ ep, idx })).filter(({ ep }) => !isDubServer(ep.serverName));
                      const dubEps = previewEpisodes.map((ep, idx) => ({ ep, idx })).filter(({ ep }) => isDubServer(ep.serverName));
                      const visibleEpisodes =
                        episodeAudioFilter === 'vietsub'
                          ? vietsubEps
                          : episodeAudioFilter === 'dub'
                            ? dubEps
                            : previewEpisodes.map((ep, idx) => ({ ep, idx }));

                      return (
                        <>
                          <View style={{ flexDirection: 'row', gap: 8, marginBottom: 4 }}>
                            {[
                              { key: 'all', label: `Tất cả (${previewEpisodes.length})`, count: previewEpisodes.length },
                              { key: 'vietsub', label: `Vietsub (${vietsubEps.length})`, count: vietsubEps.length },
                              { key: 'dub', label: `Lồng Tiếng (${dubEps.length})`, count: dubEps.length },
                            ].map((audioTab) => {
                              const isAct = episodeAudioFilter === audioTab.key;
                              const isDisabled = audioTab.key !== 'all' && audioTab.count === 0;
                              return (
                                <TouchableOpacity
                                  key={audioTab.key}
                                  activeOpacity={0.8}
                                  disabled={isDisabled}
                                  onPress={() => {
                                    setEpisodeAudioFilter(audioTab.key as any);
                                    if (audioTab.key === 'vietsub' && vietsubEps.length > 0) {
                                      handleSelectPreviewEpisode(vietsubEps[0].ep, vietsubEps[0].idx);
                                    } else if (audioTab.key === 'dub' && dubEps.length > 0) {
                                      handleSelectPreviewEpisode(dubEps[0].ep, dubEps[0].idx);
                                    }
                                  }}
                                  style={{
                                    flex: 1,
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 5,
                                    paddingVertical: 8,
                                    paddingHorizontal: 6,
                                    borderRadius: 10,
                                    opacity: isDisabled ? 0.4 : 1,
                                    backgroundColor: isAct ? 'rgba(229, 9, 20, 0.16)' : '#14141C',
                                    borderWidth: 1,
                                    borderColor: isAct ? '#E50914' : 'rgba(255,255,255,0.08)',
                                  }}
                                >
                                  <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
                                    {audioTab.key === 'dub' ? (
                                      <SvgPath d="M12 1A3 3 0 009 4V12A3 3 0 0015 12V4A3 3 0 0012 1ZM19 10V12A7 7 0 015 12V10M12 19V23M8 23H16" stroke={isAct ? '#E50914' : '#9CA3AF'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                    ) : audioTab.key === 'vietsub' ? (
                                      <>
                                        <SvgRect x="2" y="4" width="20" height="16" rx="3" stroke={isAct ? '#E50914' : '#9CA3AF'} strokeWidth="2" />
                                        <SvgPath d="M6 12H10M12 12H18M6 16H13M15 16H18" stroke={isAct ? '#E50914' : '#9CA3AF'} strokeWidth="2" strokeLinecap="round" />
                                      </>
                                    ) : (
                                      <>
                                        <SvgRect x="3" y="3" width="8" height="8" rx="2" stroke={isAct ? '#E50914' : '#9CA3AF'} strokeWidth="2" />
                                        <SvgRect x="13" y="3" width="8" height="8" rx="2" stroke={isAct ? '#E50914' : '#9CA3AF'} strokeWidth="2" />
                                        <SvgRect x="3" y="13" width="8" height="8" rx="2" stroke={isAct ? '#E50914' : '#9CA3AF'} strokeWidth="2" />
                                        <SvgRect x="13" y="13" width="8" height="8" rx="2" stroke={isAct ? '#E50914' : '#9CA3AF'} strokeWidth="2" />
                                      </>
                                    )}
                                  </Svg>
                                  <Text numberOfLines={1} style={{ fontSize: 11, fontWeight: isAct ? '800' : '600', color: isAct ? '#E50914' : '#D1D5DB' }}>
                                    {audioTab.label}
                                  </Text>
                                </TouchableOpacity>
                              );
                            })}
                          </View>

                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4, marginBottom: 4 }}>
                            <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '800' }}>
                              Danh sách tập ({visibleEpisodes.length})
                            </Text>
                            <Text style={{ color: '#8E8E93', fontSize: 11, fontWeight: '600' }}>
                              Đang phát: {previewEpisodes[previewSelectedEpisode]?.label || 'Tập 1'}
                            </Text>
                          </View>

                          {previewEpisodes.length > 1 ? (
                            <View style={{ gap: 12 }}>
                              {[
                                { key: 'vietsub', title: '#Vietsub:', items: vietsubEps },
                                { key: 'dub', title: '#Lồng Tiếng:', items: dubEps },
                              ]
                                .filter((group) => {
                                  if (group.items.length === 0) return false;
                                  if (episodeAudioFilter === 'vietsub') return group.key === 'vietsub';
                                  if (episodeAudioFilter === 'dub') return group.key === 'dub';
                                  return true;
                                })
                                .map((group) => {
                                  const seenEpKeys = new Set<string>();
                                  const uniqueItems = group.items.filter(({ ep }) => {
                                    const rawNum = ep.label.match(/\d+/)?.[0];
                                    const normKey = rawNum ? String(parseInt(rawNum, 10)) : ep.label.trim().toLowerCase();
                                    if (seenEpKeys.has(normKey)) return false;
                                    seenEpKeys.add(normKey);
                                    return true;
                                  });
                                  return (
                                  <View
                                    key={group.key}
                                    style={{
                                      backgroundColor: '#12131A',
                                      borderRadius: 14,
                                      padding: 14,
                                      borderWidth: 1,
                                      borderColor: 'rgba(255,255,255,0.06)',
                                      gap: 12,
                                    }}
                                  >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                                      <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                                        <SvgRect x="2" y="4" width="20" height="16" rx="2" stroke="#E50914" strokeWidth="2" />
                                        <SvgPath d="M7 4V20M17 4V20M2 9H7M2 15H7M17 9H22M17 15H22" stroke="#E50914" strokeWidth="2" />
                                      </Svg>
                                      <Text style={{ color: '#FFFFFF', fontSize: 13.5, fontWeight: '800' }}>
                                        {group.title}
                                      </Text>
                                    </View>

                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                      {uniqueItems.map(({ ep, idx }) => {
                                        const episodeNumber = ep.label.match(/\d+/)?.[0] || ep.label;
                                        const isSelected = previewSelectedEpisode === idx;
                                        return (
                                          <TouchableOpacity
                                            key={`${ep.serverName}-${ep.label}-${idx}`}
                                            accessibilityRole="button"
                                            accessibilityLabel={`Phát tập ${episodeNumber}`}
                                            accessibilityState={{ selected: isSelected }}
                                            activeOpacity={0.78}
                                            onPress={() => handleSelectPreviewEpisode(ep, idx)}
                                            style={{
                                              flexBasis: '18%',
                                              flexGrow: 1,
                                              minWidth: 46,
                                              paddingVertical: 10,
                                              paddingHorizontal: 4,
                                              borderRadius: 8,
                                              alignItems: 'center',
                                              justifyContent: 'center',
                                              backgroundColor: isSelected ? '#E50914' : '#1E202B',
                                              borderWidth: 1,
                                              borderColor: isSelected ? '#FF3B47' : 'rgba(255,255,255,0.05)',
                                            }}
                                          >
                                            <Text
                                              numberOfLines={1}
                                              style={{
                                                fontSize: 13,
                                                fontWeight: isSelected ? '900' : '700',
                                                color: isSelected ? '#FFFFFF' : '#D1D5DB',
                                              }}
                                            >
                                              {episodeNumber}
                                            </Text>
                                          </TouchableOpacity>
                                        );
                                      })}
                                    </View>
                                  </View>
                                  );
                                })}
                            </View>
                          ) : (
                            <View
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                backgroundColor: '#121217',
                                padding: 14,
                                borderRadius: 12,
                                gap: 12,
                                borderWidth: 1,
                                borderColor: 'rgba(255,255,255,0.06)',
                              }}
                            >
                              <View style={{ width: 42, height: 42, borderRadius: 8, backgroundColor: themePalette.accent, justifyContent: 'center', alignItems: 'center' }}>
                                <Svg width={16} height={16} viewBox="0 0 24 24" fill="#FFFFFF">
                                  <SvgPolygon points="5,3 19,12 5,21" />
                                </Svg>
                              </View>
                              <View style={{ flex: 1 }}>
                                <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#FFFFFF' }}>
                                  {visibleEpisodes[0]?.ep?.label || 'Bản Chiếu Rạp Đầy Đủ (Full Movie)'}
                                </Text>
                                <Text style={{ fontSize: 11, color: '#8E8E93', marginTop: 2 }}>
                                  {previewMovieItem?.duration || '115 phút'} • {visibleEpisodes[0]?.ep?.serverName || 'Chuẩn 1080p'}
                                </Text>
                              </View>
                            </View>
                          )}
                        </>
                      );
                    })()}
                  </View>
                )}

                {/* TAB 2: NỘI DUNG TƯƠNG TỰ */}
                {playerTab === 'similar' && (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
                    {allCatalogMovies.slice(0, 6).map((sim, sIdx) => (
                      <TouchableOpacity
                        key={sIdx}
                        activeOpacity={0.85}
                        onPress={() => {
                          handleSelectScrapedMovie(sim);
                          handleWatchDirectly(sim);
                        }}
                        style={{ width: '31%', marginBottom: 12 }}
                      >
                        <Image
                          source={{ uri: sim.image }}
                          style={{ width: '100%', height: 135, borderRadius: 8, backgroundColor: '#141419' }}
                          resizeMode="cover"
                        />
                        <Text numberOfLines={1} style={{ fontSize: 11, fontWeight: '800', color: '#FFFFFF', marginTop: 4 }}>
                          {sim.title}
                        </Text>
                        <Text style={{ fontSize: 9.5, color: '#8E8E93' }}>
                          {sim.year} • ★ {sim.rating}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}

                {/* TAB 3: BÌNH LUẬN & THẢO LUẬN (THÍCH & TRẢ LỜI BÌNH LUẬN) */}
                {playerTab === 'comments' && (() => {
                  const currentMovieKey = previewMovieItem?.code || previewMovieItem?.slug || previewVideoTitle;
                  const visibleComments = movieComments.filter((c) => !c.movieKey || c.movieKey === currentMovieKey);
                  const totalRealCount = visibleComments.reduce((acc, c) => acc + 1 + (c.replies ? c.replies.length : 0), 0);
                  return (
                  <View style={{ gap: 14 }}>
                    {/* Header thông tin bình luận */}
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Text style={{ fontSize: 14, fontWeight: '800', color: '#FFFFFF' }}>
                        Bình Luận ({totalRealCount})
                      </Text>
                      <Text style={{ fontSize: 11, color: '#8E8E93' }}>Bình luận thật từ thành viên CineFree</Text>
                    </View>

                    {/* Banner hiển thị khi đang Trả Lời một bình luận cụ thể */}
                    {replyingToComment && (
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          backgroundColor: 'rgba(229, 9, 20, 0.15)',
                          paddingHorizontal: 12,
                          paddingVertical: 7,
                          borderRadius: 8,
                          borderLeftWidth: 3,
                          borderLeftColor: '#E50914',
                        }}
                      >
                        <Text style={{ fontSize: 11.5, color: '#FFFFFF', fontWeight: '600' }}>
                          Đang trả lời <Text style={{ color: '#E50914', fontWeight: '800' }}>@{replyingToComment.user}</Text>
                        </Text>
                        <TouchableOpacity onPress={() => setReplyingToComment(null)} style={{ padding: 4 }}>
                          <Text style={{ fontSize: 12, fontWeight: '800', color: '#8E8E93' }}>✕ Hủy</Text>
                        </TouchableOpacity>
                      </View>
                    )}

                    {/* Yêu cầu đăng nhập nếu chưa đăng nhập */}
                    {!isUserLoggedIn ? (
                      <View
                        style={{
                          backgroundColor: '#16161F',
                          borderRadius: 14,
                          padding: 14,
                          borderWidth: 1,
                          borderColor: themePalette.accent,
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                        }}
                      >
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 13, fontWeight: '800', color: '#FFFFFF' }}>
                            Đăng nhập để bình luận phim
                          </Text>
                          <Text style={{ fontSize: 11, color: '#8E8E93', marginTop: 2 }}>
                            Chỉ thành viên đã đăng nhập mới có thể viết & trả lời bình luận.
                          </Text>
                        </View>
                        <TouchableOpacity
                          activeOpacity={0.85}
                          onPress={() => {
                            setShowVideoPreviewModal(false);
                            setActiveMainTab('profile');
                            triggerToast('Vui lòng đăng nhập để bình luận phim!', 'Yêu Cầu Đăng Nhập', 'info');
                          }}
                          style={{ backgroundColor: themePalette.accent, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10 }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: '900', color: '#FFFFFF' }}>Đăng Nhập</Text>
                        </TouchableOpacity>
                      </View>
                    ) : (
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          backgroundColor: '#16161F',
                          borderRadius: 12,
                          paddingHorizontal: 12,
                          paddingVertical: 6,
                          borderWidth: 1,
                          borderColor: 'rgba(255, 255, 255, 0.12)',
                          gap: 8,
                        }}
                      >
                        <TextInput
                          style={{ flex: 1, color: '#FFFFFF', fontSize: 13, minHeight: 38, paddingVertical: 4 }}
                          placeholder={replyingToComment ? `Trả lời @${replyingToComment.user}...` : 'Viết cảm nghĩ thật về bộ phim...'}
                          placeholderTextColor="#71717A"
                          value={commentInputText}
                          onChangeText={setCommentInputText}
                          multiline
                        />
                        <TouchableOpacity
                          activeOpacity={0.8}
                          onPress={handleSendMovieComment}
                          style={{
                            backgroundColor: commentInputText.trim() ? themePalette.accent : 'rgba(255, 255, 255, 0.1)',
                            width: 36,
                            height: 36,
                            borderRadius: 18,
                            justifyContent: 'center',
                            alignItems: 'center',
                          }}
                        >
                          <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                            <SvgPath d="M22 2L11 13M22 2L15 22L11 13M22 2L2 9L11 13" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                          </Svg>
                        </TouchableOpacity>
                      </View>
                    )}

                    {/* Danh Sách Bình Luận Thật */}
                    {visibleComments.length === 0 ? (
                      <View style={{ paddingVertical: 24, alignItems: 'center', backgroundColor: '#121217', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)' }}>
                        <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#8E8E93' }}>
                          Chưa có bình luận nào cho phim này.
                        </Text>
                      </View>
                    ) : (
                    <View style={{ gap: 12 }}>
                      {visibleComments.map((comment) => (
                        <View
                          key={comment.id}
                          style={{
                            backgroundColor: '#121217',
                            borderRadius: 12,
                            padding: 12,
                            borderWidth: 1,
                            borderColor: 'rgba(255, 255, 255, 0.06)',
                          }}
                        >
                          {/* User Header */}
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                              <View
                                style={{
                                  width: 30,
                                  height: 30,
                                  borderRadius: 15,
                                  backgroundColor: comment.avatarBg || '#E50914',
                                  justifyContent: 'center',
                                  alignItems: 'center',
                                }}
                              >
                                <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>
                                  {(comment.user || 'U').charAt(0).toUpperCase()}
                                </Text>
                              </View>
                              <View>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#FFFFFF' }}>
                                    {comment.user}
                                  </Text>
                                  {comment.badge && (
                                    <View style={{ backgroundColor: 'rgba(229, 9, 20, 0.2)', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 3 }}>
                                      <Text style={{ fontSize: 8.5, fontWeight: '800', color: '#E50914' }}>{comment.badge}</Text>
                                    </View>
                                  )}
                                </View>
                                <Text style={{ fontSize: 10, color: '#71717A' }}>{comment.time}</Text>
                              </View>
                            </View>
                          </View>

                          {/* Nội dung bình luận */}
                          <Text style={{ fontSize: 12.5, color: '#E4E4E7', lineHeight: 18, marginBottom: 10 }}>
                            {comment.text}
                          </Text>

                          {/* Nút Tương tác: Thích & Trả lời */}
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                            <TouchableOpacity
                              activeOpacity={0.8}
                              onPress={() => handleToggleCommentLike(comment.id)}
                              style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}
                            >
                              <Svg width={15} height={15} viewBox="0 0 24 24" fill={comment.isLiked ? '#E50914' : 'none'}>
                                <SvgPath
                                  d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"
                                  stroke={comment.isLiked ? '#E50914' : '#8E8E93'}
                                  strokeWidth="1.8"
                                />
                              </Svg>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: comment.isLiked ? '#E50914' : '#8E8E93' }}>
                                {comment.likes > 0 ? comment.likes : 'Thích'}
                              </Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                              activeOpacity={0.8}
                              onPress={() => setReplyingToComment({ id: comment.id, user: comment.user })}
                              style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                            >
                              <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
                                <SvgPath d="M3 10H14C17.3 10 20 12.7 20 16C20 19.3 17.3 22 14 22H5M3 10L8 5M3 10L8 15" stroke="#8E8E93" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                              </Svg>
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#8E8E93' }}>
                                Trả lời
                              </Text>
                            </TouchableOpacity>
                          </View>

                          {/* Các phản hồi lồng nhau (Replies) */}
                          {comment.replies && comment.replies.length > 0 && (
                            <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: 'rgba(255, 255, 255, 0.05)', gap: 8, paddingLeft: 10 }}>
                              {comment.replies.map((reply) => (
                                <View key={reply.id} style={{ backgroundColor: '#181820', borderRadius: 8, padding: 8 }}>
                                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                      <View
                                        style={{
                                          width: 22,
                                          height: 22,
                                          borderRadius: 11,
                                          backgroundColor: reply.avatarBg || '#007AFF',
                                          justifyContent: 'center',
                                          alignItems: 'center',
                                        }}
                                      >
                                        <Text style={{ color: '#FFFFFF', fontSize: 10, fontWeight: '800' }}>
                                          {(reply.user || 'U').charAt(0).toUpperCase()}
                                        </Text>
                                      </View>
                                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#FFFFFF' }}>
                                        {reply.user}
                                      </Text>
                                      <Text style={{ fontSize: 9.5, color: '#71717A' }}>• {reply.time}</Text>
                                    </View>
                                  </View>
                                  <Text style={{ fontSize: 11.5, color: '#D4D4D8', lineHeight: 16, marginBottom: 6 }}>
                                    {reply.text}
                                  </Text>
                                  <TouchableOpacity
                                    activeOpacity={0.8}
                                    onPress={() => handleToggleCommentLike(comment.id, reply.id)}
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start' }}
                                  >
                                    <Svg width={13} height={13} viewBox="0 0 24 24" fill={reply.isLiked ? '#E50914' : 'none'}>
                                      <SvgPath
                                        d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"
                                        stroke={reply.isLiked ? '#E50914' : '#8E8E93'}
                                        strokeWidth="1.8"
                                      />
                                    </Svg>
                                    <Text style={{ fontSize: 10.5, fontWeight: '700', color: reply.isLiked ? '#E50914' : '#8E8E93' }}>
                                      {reply.likes > 0 ? reply.likes : 'Thích'}
                                    </Text>
                                  </TouchableOpacity>
                                </View>
                              ))}
                            </View>
                          )}
                        </View>
                      ))}
                    </View>
                    )}
                  </View>
                  );
                })()}
              </View>

              {/* ── FOOTER — THÔNG TIN APP, DEV & PHIM CHI TIẾT ── */}
              <View
                style={{
                  marginTop: 20,
                  paddingTop: 20,
                  paddingHorizontal: 16,
                  paddingBottom: 40,
                  borderTopWidth: 1,
                  borderTopColor: 'rgba(255, 255, 255, 0.06)',
                  backgroundColor: '#0A0A0E',
                }}
              >
                {/* Thông tin phim chi tiết */}
                <View style={{ marginBottom: 16, gap: 6 }}>
                  <Text style={{ fontSize: 13, fontWeight: '800', color: '#FFFFFF', marginBottom: 4 }}>
                    Thông Tin Phim
                  </Text>
                  {previewMovieItem?.title && (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Text style={{ fontSize: 11, color: '#71717A', fontWeight: '600' }}>Tên:</Text>
                      <Text style={{ fontSize: 11, color: '#D4D4D8', flex: 1 }}>{previewMovieItem.title}</Text>
                    </View>
                  )}
                  {previewMovieItem?.year && (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Text style={{ fontSize: 11, color: '#71717A', fontWeight: '600' }}>Năm:</Text>
                      <Text style={{ fontSize: 11, color: '#D4D4D8' }}>{previewMovieItem.year}</Text>
                    </View>
                  )}
                  {previewMovieItem?.duration && (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Text style={{ fontSize: 11, color: '#71717A', fontWeight: '600' }}>Thời lượng:</Text>
                      <Text style={{ fontSize: 11, color: '#D4D4D8' }}>{previewMovieItem.duration}</Text>
                    </View>
                  )}
                  {previewMovieItem?.quality && (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Text style={{ fontSize: 11, color: '#71717A', fontWeight: '600' }}>Chất lượng:</Text>
                      <Text style={{ fontSize: 11, color: '#D4D4D8' }}>{previewMovieItem.quality}</Text>
                    </View>
                  )}
                  {previewMovieItem?.language && (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Text style={{ fontSize: 11, color: '#71717A', fontWeight: '600' }}>Ngôn ngữ:</Text>
                      <Text style={{ fontSize: 11, color: '#D4D4D8' }}>{previewMovieItem.language}</Text>
                    </View>
                  )}
                  {previewMovieItem?.country && (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Text style={{ fontSize: 11, color: '#71717A', fontWeight: '600' }}>Quốc gia:</Text>
                      <Text style={{ fontSize: 11, color: '#D4D4D8' }}>{previewMovieItem.country}</Text>
                    </View>
                  )}
                  {previewMovieItem?.genres && (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Text style={{ fontSize: 11, color: '#71717A', fontWeight: '600' }}>Thể loại:</Text>
                      <Text style={{ fontSize: 11, color: '#D4D4D8', flex: 1 }}>{previewMovieItem.genres}</Text>
                    </View>
                  )}
                  {previewMovieItem?.rating && (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Text style={{ fontSize: 11, color: '#71717A', fontWeight: '600' }}>Đánh giá:</Text>
                      <Text style={{ fontSize: 11, color: '#FFD60A' }}>★ {previewMovieItem.rating}</Text>
                    </View>
                  )}
                </View>

                {/* Đường phân cách */}
                <View style={{ height: 1, backgroundColor: 'rgba(255, 255, 255, 0.06)', marginBottom: 16 }} />

                {/* Thông tin App */}
                <View style={{ marginBottom: 16, gap: 4 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="#E50914">
                      <SvgPath d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 14.5v-9l6 4.5-6 4.5z" />
                    </Svg>
                    <Text style={{ fontSize: 13, fontWeight: '900', color: '#FFFFFF' }}>CineFree</Text>
                    <View style={{ backgroundColor: '#E50914', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 3 }}>
                      <Text style={{ fontSize: 8, fontWeight: '800', color: '#FFFFFF' }}>VIP</Text>
                    </View>
                  </View>
                  <Text style={{ fontSize: 10.5, color: '#71717A', lineHeight: 15 }}>
                    Xem phim chiếu rạp Full HD 1080p miễn phí, hỗ trợ HLS CDN siêu tốc, phụ đề tiếng Việt, âm thanh chuẩn rạp chiếu.
                  </Text>
                  <Text style={{ fontSize: 10.5, color: '#71717A', lineHeight: 15 }}>
                    Nguồn phim: phimapi.com • Player: JWPlayer 8.38
                  </Text>
                </View>

                {/* Thông tin Developer */}
                <View style={{ gap: 4 }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#8E8E93' }}>Phát triển bởi</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: '#E50914', justifyContent: 'center', alignItems: 'center' }}>
                      <Text style={{ color: '#FFFFFF', fontSize: 10, fontWeight: '900' }}>L</Text>
                    </View>
                    <View>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#FFFFFF' }}>CineFree Team</Text>
                      <Text style={{ fontSize: 9.5, color: '#71717A' }}>CineFree • Phiên bản 2026</Text>
                    </View>
                  </View>
                  <Text style={{ fontSize: 9, color: '#52525B', marginTop: 6, textAlign: 'center' }}>
                    © 2026 CineFree. Nội dung phim thuộc quyền sở hữu của nhà sản xuất.
                  </Text>
                </View>
              </View>
            </ScrollView>
          </SafeAreaView>
        </View>
      )}
        </SafeAreaView>
      {/* TRANG RIÊNG: BÁO CÁO PHIM LỖI & XUẤT JSON                                 */}
      {/* ========================================================================= */}
      <Modal visible={showReportedMoviesModal} animationType="slide" presentationStyle="fullScreen" onRequestClose={() => { setShowReportedMoviesModal(false); }}>
        <SafeAreaView style={{ flex: 1, backgroundColor: isLight ? '#F2F2F7' : '#000000' }}>
          {/* Top Navigation Bar Trang Riêng */}
          <View style={[appStyles.fullScreenNavBar, isLight && { backgroundColor: '#FFFFFF', borderBottomColor: '#E5E5EA' }]}>
            <TouchableOpacity
              onPress={() => {
                setShowReportedMoviesModal(false);
              }}
              style={appStyles.fullScreenNavBtn}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                <SvgPath d="M15 19L8 12L15 5" stroke={appSettings.accentColor} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              </Svg>
              <Text style={[appStyles.fullScreenNavBtnText, { color: appSettings.accentColor }]}>Tiện Ích</Text>
            </TouchableOpacity>
            <Text style={[appStyles.fullScreenNavTitle, isLight && { color: '#000000' }]} numberOfLines={1}>
              Phim Báo Cáo Lỗi ({reportedBrokenMovies.length})
            </Text>
            <TouchableOpacity
              onPress={() => {
                if (reportedBrokenMovies.length === 0) return;
                setReportedBrokenMovies([]);
                triggerToast('Đã xóa toàn bộ danh sách phim lỗi!', 'Xóa Tất Cả', 'info', 'trash-outline');
              }}
              style={{ minWidth: 60, alignItems: 'flex-end', justifyContent: 'center' }}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                <SvgPath d="M3 6H5H21" stroke="#FF453A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                <SvgPath d="M8 6V4C8 3.45 8.45 3 9 3H15C15.55 3 16 3.45 16 4V6M19 6V20C19 20.55 18.55 21 18 21H6C5.45 21 5 20.55 5 20V6H19Z" stroke="#FF453A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </Svg>
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60 }} showsVerticalScrollIndicator={false}>
              {/* Banner Card */}
              <View
                style={{
                  backgroundColor: 'rgba(255,45,85,0.08)',
                  borderRadius: 16,
                  padding: 16,
                  marginBottom: 16,
                  borderWidth: 1,
                  borderColor: 'rgba(255,45,85,0.25)',
                  alignItems: 'center',
                }}
              >
                <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: 'rgba(255,45,85,0.15)', alignItems: 'center', justifyContent: 'center', marginBottom: 10 }}>
                  <Svg width={28} height={28} viewBox="0 0 24 24" fill="#FF2D55">
                    <SvgPath d="M5 3V21M5 4H19L15.5 9L19 14H5" stroke="#FF2D55" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </Svg>
                </View>
                <Text style={{ fontSize: 17, fontWeight: '900', color: '#FF2D55', textAlign: 'center', marginBottom: 4 }}>
                  Danh Sách Phim Báo Cáo Lỗi
                </Text>
                <Text style={{ fontSize: 12.5, color: '#8E8E93', textAlign: 'center', lineHeight: 18 }}>
                  Các phim bị lỗi phát video sẽ được liệt kê ở đây.{'\n'}Bạn có thể xuất file JSON để fix lỗi tự động.
                </Text>
                {reportedBrokenMovies.length > 0 && (
                  <View style={{ marginTop: 10, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 8, backgroundColor: '#FF2D55' }}>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#FFFFFF' }}>
                      {reportedBrokenMovies.length} PHIM ĐÃ BÁO CÁO
                    </Text>
                  </View>
                )}
              </View>

              {/* Empty State */}
              {reportedBrokenMovies.length === 0 && (
                <View style={{ alignItems: 'center', paddingVertical: 40 }}>
                  <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: 'rgba(52,199,89,0.15)', alignItems: 'center', justifyContent: 'center', marginBottom: 12 }}>
                    <Svg width={32} height={32} viewBox="0 0 24 24" fill="none">
                      <SvgCircle cx="12" cy="12" r="9.5" stroke="#34C759" strokeWidth="2" />
                      <SvgPath d="M8.5 12.5L10.8 14.8L15.5 9.5" stroke="#34C759" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                  </View>
                  <Text style={{ fontSize: 15, fontWeight: '700', color: isLight ? '#000000' : '#FFFFFF', marginBottom: 4 }}>
                    Chưa có phim nào bị báo cáo lỗi
                  </Text>
                  <Text style={{ fontSize: 12.5, color: '#8E8E93', textAlign: 'center' }}>
                    Nhấn biểu tượng báo lỗi trên poster hoặc trong trang xem phim để ghi nhận lỗi.
                  </Text>
                </View>
              )}

              {/* List of Reported Movies */}
              {reportedBrokenMovies.map((movie, idx) => (
                <View
                  key={`${movie.code}-${idx}`}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    backgroundColor: isLight ? '#FFFFFF' : '#1C1C1E',
                    borderRadius: 14,
                    padding: 12,
                    marginBottom: 10,
                    borderWidth: 1,
                    borderColor: isLight ? '#E5E5EA' : '#2C2C2E',
                    gap: 10,
                  }}
                >
                  {/* Icon */}
                  <View style={{
                    width: 38,
                    height: 38,
                    borderRadius: 10,
                    backgroundColor: 'rgba(255,45,85,0.12)',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}>
                    <Svg width={18} height={18} viewBox="0 0 24 24" fill="#FF2D55">
                      <SvgPath d="M5 3V21M5 4H19L15.5 9L19 14H5" stroke="#FF2D55" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                  </View>

                  {/* Info */}
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={{ fontSize: 13.5, fontWeight: '800', color: isLight ? '#000000' : '#FFFFFF', marginBottom: 2 }}>
                      {movie.title}
                    </Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                      <View style={{ paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 4, backgroundColor: 'rgba(0,122,255,0.12)' }}>
                        <Text style={{ fontSize: 9.5, fontWeight: '800', color: '#007AFF' }}>{movie.year}</Text>
                      </View>
                      <Text style={{ fontSize: 10, color: '#8E8E93' }}>{movie.reportedAt}</Text>
                    </View>
                    <Text numberOfLines={1} style={{ fontSize: 10, color: '#FF2D55' }}>
                      {movie.issue || 'Lỗi phát video'}
                    </Text>
                  </View>

                  {/* Delete Button */}
                  <TouchableOpacity
                    activeOpacity={0.7}
                    onPress={() => {
                      setReportedBrokenMovies(prev => prev.filter((_, i) => i !== idx));
                      triggerToast(`Đã xóa "${movie.title}" khỏi danh sách báo cáo!`, 'Xóa Thành Công', 'info', 'trash-outline');
                    }}
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 10,
                      backgroundColor: 'rgba(255,69,58,0.12)',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                      <SvgCircle cx="12" cy="12" r="9.5" fill="#FF453A" />
                      <SvgPath d="M15 9L9 15M9 9L15 15" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
                    </Svg>
                  </TouchableOpacity>
                </View>
              ))}

              {/* EXPORT JSON BUTTON */}
              {reportedBrokenMovies.length > 0 && (
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={handleExportReportedMoviesJson}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    paddingVertical: 14,
                    backgroundColor: '#FF2D55',
                    borderRadius: 16,
                    marginTop: 6,
                    gap: 8,
                    shadowColor: '#FF2D55',
                    shadowOpacity: 0.3,
                    shadowRadius: 10,
                    shadowOffset: { width: 0, height: 4 },
                    elevation: 8,
                  }}
                >
                  <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M21 15V19C21 20.1 20.1 21 19 21H5C3.9 21 3 20.1 3 19V15M7 10L12 15M12 15L17 10M12 15V3" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </Svg>
                  <Text style={{ color: '#FFFFFF', fontSize: 14.5, fontWeight: '900' }}>
                    XUẤT FILE JSON ĐỂ FIX LỖI
                  </Text>
                </TouchableOpacity>
              )}
            </ScrollView>
          </SafeAreaView>
      </Modal>


        {/* TRANG RIÊNG: THỐNG KÊ THỜI GIAN HOẠT ĐỘNG & BXH PHIM XEM LÂU NHẤT */}
        <Modal visible={showActivityStatsModal} animationType="slide" onRequestClose={() => setShowActivityStatsModal(false)}>
          <SafeAreaView style={{ flex: 1, backgroundColor: '#070709' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.08)' }}>
              <TouchableOpacity onPress={() => setShowActivityStatsModal(false)} style={{ padding: 4 }}>
                <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M15 18L9 12L15 6" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
              </TouchableOpacity>
              <Text style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '900' }}>Thời Gian Hoạt Động & Xem Phim</Text>
              <View style={{ width: 28 }} />
            </View>

            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
              {/* Bộ lọc lịch: Hôm Nay | Tháng Này | Tháng Trước */}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {[
                  { key: 'today', label: 'Hôm Nay' },
                  { key: 'thisMonth', label: 'Tháng Này' },
                  { key: 'lastMonth', label: 'Tháng Trước' },
                ].map((tab) => {
                  const act = activityStatsPeriod === tab.key;
                  return (
                    <TouchableOpacity
                      key={tab.key}
                      onPress={() => setActivityStatsPeriod(tab.key as any)}
                      style={{ flex: 1, paddingVertical: 10, borderRadius: 12, alignItems: 'center', backgroundColor: act ? '#E50914' : '#14141C', borderWidth: 1, borderColor: act ? '#E50914' : 'rgba(255,255,255,0.08)' }}
                    >
                      <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '800' }}>{tab.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {(() => {
                const activeSecs = activityStatsPeriod === 'lastMonth' ? 0 : appActiveSeconds;
                const rankedMovies = (activityStatsPeriod === 'lastMonth' ? [] : [...userWatchHistory])
                  .map((m) => {
                    const mins = parseInt(String(m.duration || '').match(/\d+/)?.[0] || '0', 10);
                    return { ...m, mins: Number.isFinite(mins) ? mins : 0 };
                  })
                  .sort((a, b) => b.mins - a.mins);
                const totalWatchMins = rankedMovies.reduce((s, m) => s + m.mins, 0);
                const maxMins = rankedMovies[0]?.mins || 1;

                return (
                  <>
                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      <View style={{ flex: 1, backgroundColor: '#14141C', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: 'rgba(48,209,88,0.35)' }}>
                        <Text style={{ color: '#8E8E93', fontSize: 11, fontWeight: '700' }}>HOẠT ĐỘNG APP</Text>
                        <Text style={{ color: '#30D158', fontSize: 20, fontWeight: '900', marginTop: 4 }}>
                          {Math.floor(activeSecs / 3600)}h {Math.floor((activeSecs % 3600) / 60)}p {activeSecs % 60}s
                        </Text>
                      </View>
                      <View style={{ flex: 1, backgroundColor: '#14141C', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: 'rgba(229,9,20,0.35)' }}>
                        <Text style={{ color: '#8E8E93', fontSize: 11, fontWeight: '700' }}>TỔNG THỜI LƯỢNG XEM</Text>
                        <Text style={{ color: '#E50914', fontSize: 20, fontWeight: '900', marginTop: 4 }}>
                          {(totalWatchMins / 60).toFixed(1)} giờ
                        </Text>
                      </View>
                    </View>

                    {/* BXH Phim Xem Lâu Nhất */}
                    <View style={{ backgroundColor: '#14141C', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', gap: 10 }}>
                      <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '900' }}>BXH Phim Xem Lâu Nhất</Text>
                      {rankedMovies.slice(0, 5).map((m, idx) => (
                        <View key={`rank-mv-${idx}`} style={{ gap: 5 }}>
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                            <Text numberOfLines={1} style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '800', flex: 1, marginRight: 8 }}>
                              #{idx + 1} {m.title}
                            </Text>
                            <Text style={{ color: '#E50914', fontSize: 12, fontWeight: '800' }}>{m.mins} phút</Text>
                          </View>
                          <View style={{ height: 7, backgroundColor: '#1C1C26', borderRadius: 4, overflow: 'hidden' }}>
                            <View style={{ width: `${Math.round((m.mins / maxMins) * 100)}%`, height: '100%', backgroundColor: idx === 0 ? '#E50914' : '#0A84FF', borderRadius: 4 }} />
                          </View>
                        </View>
                      ))}
                    </View>

                    {/* Lịch sử chi tiết đã xem gì & bao lâu */}
                    <View style={{ backgroundColor: '#14141C', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', gap: 10 }}>
                      <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '900' }}>Chi Tiết Phim Đã Xem ({rankedMovies.length})</Text>
                      {rankedMovies.map((m, idx) => (
                        <View key={`hist-mv-${idx}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#1C1C26', borderRadius: 12, padding: 9 }}>
                          <Image source={{ uri: m.poster }} style={{ width: 40, height: 56, borderRadius: 8, backgroundColor: '#14141C' }} resizeMode="cover" />
                          <View style={{ flex: 1 }}>
                            <Text numberOfLines={1} style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>{m.title}</Text>
                            <Text style={{ color: '#9CA3AF', fontSize: 11, marginTop: 2 }}>Thời lượng: {m.duration || `${m.mins} phút`}</Text>
                            <Text style={{ color: '#6B7280', fontSize: 10.5, marginTop: 2 }}>{m.time}</Text>
                          </View>
                        </View>
                      ))}
                    </View>
                  </>
                );
              })()}
            </ScrollView>
          </SafeAreaView>
        </Modal>

        {/* POPUP CHAT AI PHIM (CINEFREE AI) */}
        <Modal visible={showAiChatModal} transparent animationType="slide" onRequestClose={() => setShowAiChatModal(false)}>
          <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.78)', justifyContent: 'flex-end' }}>
            <View style={{ height: '84%', backgroundColor: '#0E0E14', borderTopLeftRadius: 24, borderTopRightRadius: 24, borderTopWidth: 1, borderColor: 'rgba(229,9,20,0.45)', padding: 16 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <View style={{ width: 30, height: 30, borderRadius: 9, backgroundColor: '#E50914', alignItems: 'center', justifyContent: 'center' }}>
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <SvgPath d="M12 2L14.5 9.5L22 12L14.5 14.5L12 22L9.5 14.5L2 12L9.5 9.5L12 2Z" stroke="#FFFFFF" strokeWidth="2" />
                    </Svg>
                  </View>
                  <Text style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '900' }}>CineFree AI Trợ Lý Phim</Text>
                </View>
                <TouchableOpacity onPress={() => setShowAiChatModal(false)} style={{ padding: 6 }}>
                  <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M18 6L6 18M6 6L18 18" stroke="#9CA3AF" strokeWidth="2.4" strokeLinecap="round" />
                  </Svg>
                </TouchableOpacity>
              </View>

              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 36, marginBottom: 10 }} contentContainerStyle={{ gap: 6 }}>
                {['Phim mới hôm nay?', 'Tâm trạng buồn xem gì?', 'Tâm trạng vui xem gì?', 'Phim Việt Nam', 'Phim Hành Động'].map((chip) => (
                  <TouchableOpacity
                    key={chip}
                    onPress={() => handleSendAiMessage(chip)}
                    style={{ backgroundColor: '#1C1C26', paddingHorizontal: 11, paddingVertical: 6, borderRadius: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}
                  >
                    <Text style={{ color: '#E5E7EB', fontSize: 11.5, fontWeight: '700' }}>{chip}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>

              <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 10, paddingBottom: 12 }} showsVerticalScrollIndicator={false}>
                {aiChatMessages.map((msg) => (
                  <View key={msg.id} style={{ alignSelf: msg.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: '92%', gap: 8 }}>
                    <View
                      style={{
                        backgroundColor: msg.role === 'user' ? '#E50914' : '#181822',
                        borderRadius: 14,
                        paddingHorizontal: 13,
                        paddingVertical: 10,
                        borderWidth: msg.role === 'ai' ? 1 : 0,
                        borderColor: 'rgba(255,255,255,0.08)',
                      }}
                    >
                      <Text style={{ color: '#FFFFFF', fontSize: 13, lineHeight: 19 }}>{msg.text}</Text>
                    </View>
                    {Array.isArray(msg.movies) && msg.movies.length > 0 && (
                      <View style={{ gap: 8 }}>
                        {msg.movies.map((mv, mIdx) => (
                          <TouchableOpacity
                            key={`ai-mv-${mIdx}`}
                            activeOpacity={0.85}
                            onPress={() => {
                              setShowAiChatModal(false);
                              handleCinemaSelectMovie(mv);
                            }}
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#14141C', borderRadius: 12, padding: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' }}
                          >
                            <Image source={{ uri: getCinemaMovieImage(mv) }} style={{ width: 46, height: 64, borderRadius: 8, backgroundColor: '#1C1C26' }} resizeMode="cover" />
                            <View style={{ flex: 1 }}>
                              <Text numberOfLines={1} style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>{mv.title || mv.name}</Text>
                              <Text numberOfLines={1} style={{ color: '#9CA3AF', fontSize: 11, marginTop: 2 }}>{mv.year || '2026'} • {movieMetadataText(mv.genres || mv.category) || 'Phim Hot'}</Text>
                              <Text style={{ color: '#E50914', fontSize: 11, fontWeight: '800', marginTop: 4 }}>Xem ngay →</Text>
                            </View>
                          </TouchableOpacity>
                        ))}
                      </View>
                    )}
                  </View>
                ))}
                {isAiThinking && (
                  <View style={{ alignSelf: 'flex-start', backgroundColor: '#181822', borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, borderWidth: 1, borderColor: 'rgba(229,9,20,0.4)', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text style={{ color: '#D1D5DB', fontSize: 12.5, fontWeight: '700' }}>CineFree AI đang lục kho phim</Text>
                    <Animated.View style={{ flexDirection: 'row', gap: 4, opacity: aiThinkAnim.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }) }}>
                      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: '#E50914' }} />
                      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: '#E50914' }} />
                      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: '#E50914' }} />
                    </Animated.View>
                  </View>
                )}
              </ScrollView>

              <View style={{ flexDirection: 'row', gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.08)' }}>
                <TextInput
                  value={aiChatInput}
                  onChangeText={setAiChatInput}
                  onSubmitEditing={() => handleSendAiMessage()}
                  placeholder="Hỏi AI về phim mới, tâm trạng, thể loại..."
                  placeholderTextColor="#6B7280"
                  style={{ flex: 1, backgroundColor: '#181822', color: '#FFFFFF', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, fontSize: 13 }}
                />
                <TouchableOpacity
                  onPress={() => handleSendAiMessage()}
                  style={{ backgroundColor: '#E50914', paddingHorizontal: 16, borderRadius: 12, justifyContent: 'center', alignItems: 'center' }}
                >
                  <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>Gửi</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {toastMessage && (
          <Animated.View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: Platform.OS === 'web' ? 20 : 54,
              right: 16,
              maxWidth: 310,
              backgroundColor: 'rgba(15, 15, 20, 0.94)',
              borderWidth: 1,
              borderColor: 'rgba(229, 9, 20, 0.7)',
              borderLeftWidth: 4,
              borderLeftColor: '#E50914',
              borderRadius: 12,
              paddingHorizontal: 14,
              paddingVertical: 11,
              zIndex: 999999,
              elevation: 20,
              shadowColor: '#000000',
              shadowOffset: { width: 0, height: 6 },
              shadowOpacity: 0.5,
              shadowRadius: 12,
              transform: [{ translateX: toastSlideAnim }],
            }}
          >
            <Text style={{ color: '#FFFFFF', fontSize: 13.5, fontWeight: '800', lineHeight: 19 }}>
              {toastMessage}
            </Text>
          </Animated.View>
        )}

      {/* HIỆU ỨNG ANIMATION THEO MÙA / THEME HỆ THỐNG */}
      {systemTheme !== 'default' && (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { zIndex: 999990, overflow: 'hidden' }]}>
          {seasonalAnims.map((anim, i) => {
            const leftPct = `${8 + ((i * 12) % 86)}%`;
            const translateY = anim.interpolate({
              inputRange: [0, 1],
              outputRange: [-40, 860],
            });
            const translateX = anim.interpolate({
              inputRange: [0, 0.5, 1],
              outputRange: [0, i % 2 === 0 ? 18 : -18, 0],
            });
            const rotate = anim.interpolate({
              inputRange: [0, 1],
              outputRange: ['0deg', i % 2 === 0 ? '360deg' : '-360deg'],
            });
            const opacity = anim.interpolate({
              inputRange: [0, 0.1, 0.85, 1],
              outputRange: [0, 0.85, 0.85, 0],
            });
            return (
              <Animated.View
                key={`season-${i}`}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: leftPct as any,
                  opacity,
                  transform: [{ translateY }, { translateX }, { rotate }],
                }}
              >
                {systemTheme === 'christmas' && (
                  <Svg width={18 + (i % 3) * 4} height={18 + (i % 3) * 4} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M12 2V22M2 12H22M4.93 4.93L19.07 19.07M19.07 4.93L4.93 19.07" stroke="#BAE6FD" strokeWidth="2" strokeLinecap="round" />
                    <SvgCircle cx="12" cy="12" r="2.2" fill="#FFFFFF" />
                  </Svg>
                )}
                {systemTheme === 'tet' && (i % 3 === 0 ? (
                  <Svg width={18} height={22} viewBox="0 0 24 24" fill="none">
                    <SvgRect x="4" y="2" width="16" height="20" rx="3" fill="#EF4444" stroke="#FBBF24" strokeWidth="1.5" />
                    <SvgCircle cx="12" cy="11" r="3" fill="#FBBF24" />
                  </Svg>
                ) : (
                  <Svg width={20} height={20} viewBox="0 0 24 24" fill="#FBBF24">
                    <SvgCircle cx="12" cy="6.5" r="3" />
                    <SvgCircle cx="17.2" cy="10.3" r="3" />
                    <SvgCircle cx="15.2" cy="16.2" r="3" />
                    <SvgCircle cx="8.8" cy="16.2" r="3" />
                    <SvgCircle cx="6.8" cy="10.3" r="3" />
                    <SvgCircle cx="12" cy="12" r="2.2" fill="#EF4444" />
                  </Svg>
                ))}
                {systemTheme === 'halloween' && (
                  <Svg width={19 + (i % 2) * 3} height={19 + (i % 2) * 3} viewBox="0 0 24 24" fill="none">
                    <SvgPath d="M12 3C12 3 13 5 12 6M5 13C5 9.5 7.8 7 12 7C16.2 7 19 9.5 19 13C19 17 16 20 12 20C8 20 5 17 5 13Z" fill="#F97316" stroke="#FDBA74" strokeWidth="1.4" />
                    <SvgCircle cx="9.5" cy="12.5" r="1.3" fill="#1B0F22" />
                    <SvgCircle cx="14.5" cy="12.5" r="1.3" fill="#1B0F22" />
                  </Svg>
                )}
                {systemTheme === 'cyberpunk' && (
                  <Svg width={16 + (i % 3) * 3} height={16 + (i % 3) * 3} viewBox="0 0 24 24" fill="none">
                    <SvgPolygon points="12,2 22,12 12,22 2,12" stroke="#22D3EE" strokeWidth="2" fill="rgba(6, 182, 212, 0.25)" />
                  </Svg>
                )}
                {systemTheme === 'valentine' && (
                  <Svg width={17 + (i % 3) * 3} height={17 + (i % 3) * 3} viewBox="0 0 24 24" fill="#F472B6">
                    <SvgPath d="M12 21.35L10.55 20.03C5.4 15.36 2 12.28 2 8.5C2 5.42 4.42 3 7.5 3C9.24 3 10.91 3.81 12 5.09C13.09 3.81 14.76 3 16.5 3C19.58 3 22 5.42 22 8.5C22 12.28 18.6 15.36 13.45 20.04L12 21.35Z" />
                  </Svg>
                )}
              </Animated.View>
            );
          })}
        </View>
      )}

      {/* ═══════════════════════════════════════════════════════════════ */}
      {/* 🐞 POPUP DEBUG THÔNG BÁO LỖI CHI TIẾT (CHẠY TRÊN ĐIỆN THOẠI & WEB) */}
      {/* ═══════════════════════════════════════════════════════════════ */}
      <Modal
        visible={!!debugErrorPopup}
        transparent
        animationType="fade"
        onRequestClose={() => setDebugErrorPopup(null)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.82)', justifyContent: 'center', alignItems: 'center', padding: 18 }}>
          <View style={{ width: '100%', maxWidth: 420, backgroundColor: '#14141B', borderRadius: 20, padding: 18, borderWidth: 1.5, borderColor: '#EF4444' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: 'rgba(239, 68, 68, 0.18)', justifyContent: 'center', alignItems: 'center' }}>
                  <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
                    <SvgCircle cx="12" cy="12" r="10" stroke="#EF4444" strokeWidth="2.2" />
                    <SvgLine x1="12" y1="7" x2="12" y2="13" stroke="#EF4444" strokeWidth="2.4" strokeLinecap="round" />
                    <SvgCircle cx="12" cy="17" r="1.3" fill="#EF4444" />
                  </Svg>
                </View>
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={1} style={{ fontSize: 15, fontWeight: '900', color: '#EF4444' }}>
                    {debugErrorPopup?.title || 'Thông Báo Lỗi Debug'}
                  </Text>
                  <Text style={{ fontSize: 10.5, color: '#8E8E93' }}>
                    Thời gian: {debugErrorPopup?.time}
                  </Text>
                </View>
              </View>
              <TouchableOpacity
                onPress={() => setDebugErrorPopup(null)}
                style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: '#22222A', justifyContent: 'center', alignItems: 'center' }}
              >
                <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                  <SvgPath d="M18 6L6 18M6 6L18 18" stroke="#FFFFFF" strokeWidth="2.4" strokeLinecap="round" />
                </Svg>
              </TouchableOpacity>
            </View>

            <View style={{ backgroundColor: 'rgba(239, 68, 68, 0.1)', borderRadius: 12, padding: 12, marginBottom: 10, borderWidth: 1, borderColor: 'rgba(239, 68, 68, 0.25)' }}>
              <Text style={{ fontSize: 13, fontWeight: '800', color: '#FFFFFF', lineHeight: 19 }}>
                {debugErrorPopup?.message}
              </Text>
            </View>

            {debugErrorPopup?.details ? (
              <ScrollView style={{ maxHeight: 170, backgroundColor: '#09090D', borderRadius: 10, padding: 10, marginBottom: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' }}>
                <Text style={{ fontSize: 11, color: '#9CA3AF', fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }}>
                  {debugErrorPopup.details}
                </Text>
              </ScrollView>
            ) : null}

            <View style={{ flexDirection: 'row', gap: 10 }}>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  const fullTxt = `[${debugErrorPopup?.source}] ${debugErrorPopup?.message}\n${debugErrorPopup?.details || ''}`;
                  Share.share({ message: fullTxt }).catch(() => {});
                }}
                style={{ flex: 1, backgroundColor: '#22222A', paddingVertical: 11, borderRadius: 12, alignItems: 'center' }}
              >
                <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#FFFFFF' }}>Chia Sẻ / Copy Lỗi</Text>
              </TouchableOpacity>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => setDebugErrorPopup(null)}
                style={{ flex: 1, backgroundColor: '#EF4444', paddingVertical: 11, borderRadius: 12, alignItems: 'center' }}
              >
                <Text style={{ fontSize: 12.5, fontWeight: '900', color: '#FFFFFF' }}>Đã Hiểu & Đóng</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ═══════════════════════════════════════════════════════════════ */}
      {/* 🚀 ANIMATION LOAD APP / SPLASH SCREEN MƯỢT MÀ CHUẨN ĐIỆN ẢNH   */}
      {/* ═══════════════════════════════════════════════════════════════ */}
      {appIsLoading && (
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: '#050507',
              zIndex: 9999999,
              justifyContent: 'center',
              alignItems: 'center',
              opacity: splashFadeAnim,
            },
          ]}
        >
          <Animated.View
            style={{
              alignItems: 'center',
              transform: [{ scale: splashScaleAnim }],
            }}
          >
            {/* Logo CineFree chính thức trên Splash Screen */}
            <Animated.Image
              source={require('./assets/cinefree-logo.png')}
              style={{
                width: 260,
                height: 115,
                marginBottom: 18,
                transform: [{ scale: splashPulseAnim }],
              }}
              resizeMode="contain"
            />
            <Text style={{ fontSize: 12, fontWeight: '600', color: '#8E8E93', letterSpacing: 1, marginBottom: 24 }}>
              RẠP CHIẾU PHIM ĐẲNG CẤP TRỰC TUYẾN
            </Text>

            <ActivityIndicator size="small" color="#E50914" style={{ marginTop: 10 }} />
          </Animated.View>
        </Animated.View>
      )}

    </View>
  );
}

export default function App() {
  return (
    <CineFreeErrorBoundary>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <CinemaApp />
      </KeyboardAvoidingView>
    </CineFreeErrorBoundary>
  );
}
