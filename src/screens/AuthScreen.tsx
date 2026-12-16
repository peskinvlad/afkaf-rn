import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  Image,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Linking,
  Alert,
} from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import * as AppleAuthentication from 'expo-apple-authentication';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X } from 'lucide-react-native';
import { useApp } from '../hooks/useApp';
import { useTypography, FontRole } from '../theme/fonts';
import { supabase } from '../lib/supabase';
import { isDevUser } from '../constants/dev';
import { LINKS } from '../constants/links';
import { colors, radii, shadows } from '../theme/tokens';
import { logEvent } from '../lib/analytics';

// Tells expo-web-browser to close itself when the auth session completes
WebBrowser.maybeCompleteAuthSession();

// The custom scheme registered in app.json + Supabase Redirect URLs
const REDIRECT_URI = 'afkaf://auth/callback';

// Как долго после нажатия «войти» мы вообще готовы рассматривать входящий
// auth-редирект. Окно нужно для Android-случая, когда Custom Tab закрылась,
// а ссылку доставила ОС мимо промиса openAuthSessionAsync. Двух минут хватает
// на ввод пароля и 2FA; вне окна любой afkaf://auth/callback игнорируется.
const OAUTH_ACCEPT_MS = 120_000;

// Короткий технический код ошибки для аналитики (auth_error.code): только
// код/статус, без текста сообщения — в props не должно попадать ничего, что
// может содержать адрес, имя или URL (CLAUDE.md → «Аналитика»).
function errCode(e: any): string | null {
  const c = e?.code ?? e?.status ?? e?.name;
  return c == null ? null : String(c);
}

// Detect "new user" — created within last 60 seconds
function isNewUser(createdAt: string | undefined): boolean {
  if (!createdAt) return true;
  return Date.now() - new Date(createdAt).getTime() < 60_000;
}

interface Props {
  navigation: any;
}

export function AuthScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const { t, setIsGuest } = useApp();
  const { font } = useTypography();
  const styles = useMemo(() => makeStyles(font), [font]);

  const [loadingProvider, setLoadingProvider] = useState<'google' | 'apple' | null>(null);

  // Сырой текст ошибки показываем только dev-пользователю (gate по auth.users.id).
  // На экране входа сессии обычно ещё нет → false, и обычный пользователь всегда
  // видит только дружелюбный текст. После успешного Apple-входа флаг обновляем,
  // чтобы возможная ошибка записи профиля ниже тоже была подробной для dev.
  // Воронка: экран входа показан. route — Auth/Register/RegisterPrompt, from —
  // экран, с которого пришли (карта, прогулка, друзья…). Один раз на показ.
  useEffect(() => {
    const state = navigation.getState?.();
    const routes = state?.routes ?? [];
    const idx = state?.index ?? routes.length - 1;
    logEvent('auth_shown', {
      route: routes[idx]?.name ?? null,
      from: routes[idx - 1]?.name ?? null,
    });
  }, []);

  const isDevRef = useRef(false);
  // Момент последнего нажатия «войти» — для ms в auth_error / auth_cancel.
  const tapAtRef = useRef(0);
  const providerRef = useRef<'google' | 'apple' | undefined>(undefined);
  const signedInLoggedRef = useRef(false);
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      isDevRef.current = isDevUser(session?.user?.id);
    });
  }, []);

  // Единая дружелюбная ошибка входа. stage/detail — технические подробности, их
  // видит только dev; обычный пользователь всегда видит текст из i18n. Отмену
  // входа (cancel/dismiss) сюда НЕ передаём — это не ошибка, Alert не показываем.
  //
  // В аналитику уходит: stage, provider, code (короткий код ошибки) и ms —
  // сколько прошло от нажатия кнопки. ms < ~1000 значит «окно входа даже не
  // открылось» (телефон без Apple ID, автоматическая проверка), а не «человек
  // пытался и не смог». detail (сырой текст) в аналитику НЕ отправляется.
  function showAuthError(
    stage: string,
    detail?: string,
    meta?: { provider?: 'google' | 'apple'; code?: string | null },
  ): void {
    logEvent('auth_error', {
      stage,
      provider: meta?.provider ?? null,
      code: meta?.code ?? null,
      ms: tapAtRef.current ? Date.now() - tapAtRef.current : null,
    });
    if (isDevRef.current) {
      Alert.alert(t('auth.error.title'), detail ? `${stage}\n\n${detail}` : stage);
    } else {
      Alert.alert(t('auth.error.title'), t('auth.error.body'));
    }
  }

  // ── Session established → navigate ────────────────────────────────────────
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (session?.user) {
        setIsGuest(false);
        setLoadingProvider(null);
        // Только настоящий вход и только один раз за показ экрана —
        // TOKEN_REFRESHED/INITIAL_SESSION тоже несут сессию.
        if (event === 'SIGNED_IN' && !signedInLoggedRef.current) {
          signedInLoggedRef.current = true;
          logEvent('signed_in', {
            provider: String(session.user.app_metadata?.provider ?? 'unknown'),
            is_new: isNewUser(session.user.created_at),
          });
        }
        if (isNewUser(session.user.created_at)) {
          navigation.replace('DogProfile');
        } else {
          navigation.goBack();
        }
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  // Момент, до которого принимается auth-редирект. Ноль = флоу не запускался
  // или уже завершён, и тогда любой входящий afkaf://auth/callback — чужой.
  const oauthDeadlineRef = useRef(0);

  // ── Redirect → сессия ─────────────────────────────────────────────────────
  // Принимается РОВНО ОДНА вещь: одноразовый PKCE-code из query. Он бесполезен
  // без code_verifier, который supabase-js сгенерировал при signInWithOAuth и
  // держит в локальном storage, — подсунутый снаружи code не обменяется.
  //
  // Ветка implicit-флоу (токены во фрагменте → setSession) удалена намеренно и
  // не должна возвращаться: она принимала готовую пару токенов из любой
  // ссылки, то есть логинила пользователя в аккаунт того, кто эту ссылку
  // прислал. Клиент прибит к flowType:'pkce' (lib/supabase.ts), так что
  // фрагмент с токенами в легитимном флоу не появляется в принципе.
  async function completeOAuthRedirect(url: string) {
    if (!url.startsWith(REDIRECT_URI)) return;

    const query = url.includes('?') ? url.split('?')[1].split('#')[0] : '';
    const code = new URLSearchParams(query).get('code');
    if (!code) {
      console.warn('[Auth] redirect URL carried no authorization code');
      showAuthError('Redirect без кода авторизации', url, {
        provider: providerRef.current,
        code: 'no_code',
      });
      setLoadingProvider(null);
      return;
    }

    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      console.warn('[Auth] exchangeCodeForSession error:', error.message);
      showAuthError('exchangeCodeForSession', error.message, {
        provider: providerRef.current,
        code: errCode(error),
      });
      setLoadingProvider(null);
      return;
    }
    // Успех: onAuthStateChange навигирует. Окно закрываем сразу — второй
    // редирект по этому же флоу нам уже не нужен.
    oauthDeadlineRef.current = 0;
  }

  // ── Linking-фолбэк, только внутри своего флоу ─────────────────────────────
  // Нужен для Android: Custom Tab иногда закрывается, а ссылку доставляет ОС
  // мимо промиса openAuthSessionAsync. Слушатель ЖИВ только пока идёт флоу,
  // начатый в этом приложении, и умеет лишь обменять code — setSession отсюда
  // недостижим. getInitialURL сознательно не используется: холодный старт по
  // ссылке никогда не бывает продолжением нашего флоу.
  useEffect(() => {
    const sub = Linking.addEventListener('url', ({ url }) => {
      if (Date.now() > oauthDeadlineRef.current) return; // чужой вызов схемы
      completeOAuthRedirect(url);
    });
    return () => sub.remove();
  }, []);

  // ── OAuth helper ────────────────────────────────────────────────────────────
  async function signInWith(provider: 'google' | 'apple') {
    if (loadingProvider) return;
    tapAtRef.current = Date.now();
    providerRef.current = provider;
    logEvent('auth_tap', { provider });
    setLoadingProvider(provider);
    // Окно открывается только здесь — из обработчика нажатия.
    oauthDeadlineRef.current = Date.now() + OAUTH_ACCEPT_MS;
    try {
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: REDIRECT_URI,
          skipBrowserRedirect: true,
        },
      });
      if (error || !data.url) {
        console.warn('[Auth] signInWithOAuth error:', error?.message);
        showAuthError('signInWithOAuth', error?.message ?? 'провайдер не вернул URL (data.url пуст)', {
          provider,
          code: error ? errCode(error) : 'no_url',
        });
        oauthDeadlineRef.current = 0;
        setLoadingProvider(null);
        return;
      }

      // ASWebAuthenticationSession (iOS) / Chrome Custom Tabs (Android).
      // Closes automatically when it detects a redirect to REDIRECT_URI.
      const result = await WebBrowser.openAuthSessionAsync(data.url, REDIRECT_URI);

      if (result.type === 'success') {
        await completeOAuthRedirect(result.url);
      } else {
        // type === 'cancel' / 'dismiss' — пользователь закрыл браузер без
        // редиректа. Это НЕ ошибка: Alert не показываем, просто снимаем лоадер.
        // (Android-фолбэк через Linking может позже сам довести флоу — тогда
        // onAuthStateChange навигирует.)
        console.warn(`[Auth] WebBrowser closed without redirect (type: ${result.type})`);
        // type + ms: «cancel» через доли секунды после нажатия — окно входа
        // не успело открыться, это не осознанная отмена человеком.
        logEvent('auth_cancel', {
          provider,
          type: result.type,
          ms: Date.now() - tapAtRef.current,
        });
        setLoadingProvider(null);
      }
    } catch (e: any) {
      console.warn('[Auth] signInWith exception:', e);
      showAuthError('Исключение при входе', String(e?.message ?? e), {
        provider,
        code: errCode(e),
      });
      oauthDeadlineRef.current = 0;
      setLoadingProvider(null);
    }
  }

  // ── Apple: нативный вход ──────────────────────────────────────────────────
  // Системный шит Sign in with Apple → identityToken → signInWithIdToken.
  // Никакого веб-редиректа и PKCE-обмена: провайдер валидирует токен напрямую.
  // Nonce не передаём осознанно — гайд Supabase для нативного Expo-потока его
  // не использует; expo-apple-authentication управляет nonce сам, а ручной
  // привёл бы к рассинхрону при верификации токена. onAuthStateChange навигирует
  // и сбросит loadingProvider на успехе (как и для веб-флоу).
  async function signInWithApple() {
    if (loadingProvider) return;
    tapAtRef.current = Date.now();
    providerRef.current = 'apple';
    logEvent('auth_tap', { provider: 'apple' });
    setLoadingProvider('apple');
    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
      });
      if (!credential.identityToken) {
        console.warn('[Auth] Apple credential carried no identityToken');
        showAuthError('signInAsync', 'Apple не вернул identityToken', {
          provider: 'apple',
          code: 'no_identity_token',
        });
        setLoadingProvider(null);
        return;
      }
      const { data, error } = await supabase.auth.signInWithIdToken({
        provider: 'apple',
        token: credential.identityToken,
      });
      if (error) {
        console.warn('[Auth] signInWithIdToken error:', error.message);
        showAuthError('signInWithIdToken', error.message, {
          provider: 'apple',
          code: errCode(error),
        });
        setLoadingProvider(null);
        return;
      }

      // Теперь есть user.id — обновляем dev-флаг, чтобы ошибка записи профиля
      // ниже показала подробности dev-пользователю (на входе сессии ещё не было).
      isDevRef.current = isDevUser(data.user?.id) || isDevRef.current;

      // Имя. Apple кладёт его НЕ в identityToken, а в credential.fullName и
      // отдаёт ТОЛЬКО при первом входе (дальше — null). У Google имя приходит
      // в user_metadata и попадает в profiles.display_name через триггер
      // handle_new_user; для Apple метаданных с именем нет, поэтому триггер
      // пишет плейсхолдер 'User'. Здесь перекрываем его реальным именем —
      // ровно один раз. При повторном входе fullName == null → не трогаем
      // существующее имя. Кап 50 симв. повторяет left(...,50) в триггере.
      const fn = credential.fullName;
      const name = [fn?.givenName, fn?.familyName].filter(Boolean).join(' ').trim();
      const uid = data.user?.id;
      if (name && uid) {
        const { error: pErr } = await supabase
          .from('profiles')
          .update({ display_name: name.slice(0, 50) })
          .eq('id', uid);
        if (pErr) {
          console.warn('[Auth] Apple name → profile update failed:', pErr.message);
          showAuthError('запись профиля', pErr.message, {
            provider: 'apple',
            code: errCode(pErr),
          });
        }
      }
    } catch (e: any) {
      // Пользователь закрыл системный шит (ERR_REQUEST_CANCELED) — не ошибка,
      // молча выходим без Alert. Всё остальное — показываем.
      if (e?.code !== 'ERR_REQUEST_CANCELED') {
        console.warn('[Auth] Apple signIn exception:', e);
        showAuthError('signInAsync', String(e?.message ?? e), {
          provider: 'apple',
          code: errCode(e),
        });
      } else {
        logEvent('auth_cancel', {
          provider: 'apple',
          type: 'cancel',
          ms: Date.now() - tapAtRef.current,
        });
      }
      setLoadingProvider(null);
    }
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      {/* ── Close — a guest should always have a way out ── */}
      <TouchableOpacity
        style={[styles.closeBtn, { top: insets.top + 8 }]}
        onPress={() => navigation.goBack()}
        hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
        accessibilityRole="button"
        accessibilityLabel={t('common.close')}
      >
        <X size={22} color={colors.textMuted} />
      </TouchableOpacity>

      {/* ── Logo + branding ── */}
      <View style={styles.hero}>
        <Image
          source={require('../../assets/images/logo.png')}
          style={styles.logo}
          resizeMode="contain"
          accessible
          accessibilityRole="image"
          accessibilityLabel="afkaf"
        />
        <Text style={styles.appName}>afkaf</Text>
        <Text style={styles.subtitle}>{t('auth.subtitle')}</Text>
      </View>

      {/* ── Buttons ── */}
      <View style={styles.buttons}>

        {/* Google */}
        <TouchableOpacity
          style={[styles.btnGoogle, shadows.sm]}
          onPress={() => signInWith('google')}
          activeOpacity={0.85}
          disabled={!!loadingProvider}
        >
          {loadingProvider === 'google' ? (
            <ActivityIndicator color={colors.ink} />
          ) : (
            <>
              <Text style={styles.googleIcon}>G</Text>
              <Text style={styles.btnGoogleTxt}>{t('auth.continueGoogle')}</Text>
            </>
          )}
        </TouchableOpacity>

        {/* Apple — нативная системная кнопка (требование App Review) */}
        <AppleAuthentication.AppleAuthenticationButton
          buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
          buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
          cornerRadius={radii.lg}
          style={styles.btnApple}
          onPress={signInWithApple}
        />

        {/* Legal */}
        <Text style={styles.legal}>
          {t('auth.legalPrefix')}{' '}
          <Text style={styles.legalLink} onPress={() => Linking.openURL(LINKS.terms)}>
            {t('auth.terms')}
          </Text>
          {' '}{t('auth.legalAnd')}{' '}
          <Text style={styles.legalLink} onPress={() => Linking.openURL(LINKS.privacy)}>
            {t('auth.privacy')}
          </Text>
        </Text>
      </View>
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────
const makeStyles = (font: Record<FontRole, string>) => StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.white,
    justifyContent: 'space-between',
    paddingHorizontal: 24,
  },

  closeBtn: {
    position: 'absolute',
    right: 20,
    zIndex: 10,
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Hero
  hero: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  // Логотип (logo.png — прозрачная зелёная лапа с «A», обрезанная по альфе из
  // adaptive-icon). Явные width+height в пропорции файла (490×549 → 96×108):
  // aspectRatio без height на Fabric не держит размер — Image уходил в натуральный.
  // marginBottom 4 — как у прежнего logoCircle.
  logo: {
    width: 96,
    height: 108,
    marginBottom: 4,
  },
  appName: {
    fontSize: 32,
    fontFamily: font.display,
    color: colors.ink,
    letterSpacing: -0.8,
  },
  subtitle: {
    fontSize: 16,
    fontFamily: font.bodyBold,
    color: colors.textMuted,
    textAlign: 'center',
    lineHeight: 22,
  },

  // Buttons
  buttons: {
    gap: 12,
    paddingBottom: 8,
  },

  // Google button
  btnGoogle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    height: 54,
    borderRadius: radii.lg,
    backgroundColor: colors.white,
    borderWidth: 1.5,
    borderColor: colors.borderStrong,
  },
  googleIcon: {
    fontSize: 17,
    color: '#4285F4',
    fontFamily: font.heading,
  },
  btnGoogleTxt: {
    fontSize: 16,
    fontFamily: font.bodyBold,
    color: colors.ink,
  },

  // Apple button (нативная AppleAuthenticationButton — только размер)
  btnApple: {
    height: 54,
    alignSelf: 'stretch',
  },

  // Legal
  legal: {
    fontSize: 12,
    fontFamily: font.body,
    color: colors.textMuted,
    textAlign: 'center',
    lineHeight: 18,
    marginTop: 4,
  },
  legalLink: {
    color: colors.textMuted,
    textDecorationLine: 'underline',
  },
});
