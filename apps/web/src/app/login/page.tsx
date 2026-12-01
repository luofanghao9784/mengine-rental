'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Eye, EyeOff } from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import { MengineLogo } from '@/components/mengine-logo';
import { demoLoginPrefill } from '@/lib/demo-credentials';

const showDemoLogin = process.env.NODE_ENV !== 'production';

export default function LoginPage() {
  const { login, logoutError } = useAuth();
  const router = useRouter();
  const [account, setAccount] = useState(showDemoLogin ? demoLoginPrefill.account : '');
  const [password, setPassword] = useState(showDemoLogin ? demoLoginPrefill.password : '');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(logoutError);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const committed = await login(account, password);
      if (committed) {
        router.push('/dashboard');
      } else {
        setError('当前浏览器已在其他页面完成登录，本次登录未生效，请刷新后确认当前账号');
      }
    } catch (err) {
      setError((err as Error).message || '用户名或密码不正确');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mw-entry-bg flex min-h-screen flex-col items-center justify-center px-4 py-10">
      {/* Mengine Brand Lockup matching menginework.com */}
      <div className="mb-6 flex items-center gap-3">
        <MengineLogo className="h-10 w-10 shrink-0" />
        <div>
          <div className="text-[20px] font-semibold tracking-tight text-[#191b2e]">Mengine</div>
          <div className="text-[12px] text-[#526077]">梦擎智慧租住工作空间</div>
        </div>
      </div>

      {/* Centered 400px Elevated Entry Card */}
      <div
        className="mw-page-enter w-full max-w-[400px] rounded-[24px] border border-white/90 bg-white/95 px-10 py-9 backdrop-blur-xl"
        style={{ boxShadow: 'var(--mw-shadow-entry)' }}
      >
        <h1 className="text-[22px] font-semibold text-[#191b2e]">登录梦擎租住空间</h1>
        <p className="mt-1.5 text-[13px] text-[#647189]">欢迎回来，今日房态与账务工作台已就绪。</p>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-4">
          <div>
            <label className="block text-[13px] font-medium text-[#253247]">用户名或手机号</label>
            <input
              type="text"
              placeholder="请输入用户名或手机号"
              value={account}
              onChange={(e) => setAccount(e.target.value)}
              required
              className="mt-1.5 h-[48px] w-full rounded-[12px] border border-[#8291ad]/60 bg-[#fbfcfe] px-3.5 text-[14px] text-[#191b2e] placeholder:text-[#8b8fa3] focus:border-[#245ce5] focus:outline-none focus:ring-[3px] focus:ring-[#245ce5]/15"
            />
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label className="block text-[13px] font-medium text-[#253247]">密码</label>
              <span className="text-[12px] text-[#245ce5]">企业工作空间</span>
            </div>
            <div className="relative mt-1.5">
              <input
                type={showPassword ? 'text' : 'password'}
                placeholder="请输入登录密码"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="h-[48px] w-full rounded-[12px] border border-[#8291ad]/60 bg-[#fbfcfe] pl-3.5 pr-10 text-[14px] text-[#191b2e] placeholder:text-[#8b8fa3] focus:border-[#245ce5] focus:outline-none focus:ring-[3px] focus:ring-[#245ce5]/15"
              />
              <button
                type="button"
                aria-label="切换密码显示"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#647189] hover:text-[#191b2e]"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div role="alert" className="rounded-[12px] border border-[#f3c9cb] bg-[#fff6f5] px-3.5 py-2.5 text-[12px] text-[#a43e42]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="mw-btn-primary h-[48px] w-full rounded-[12px] text-[15px] font-medium disabled:opacity-50"
          >
            {submitting ? '正在登录...' : '登录'}
          </button>
        </form>

        {showDemoLogin && demoLoginPrefill.showShortcuts ? (
          <div className="mt-6 border-t border-[#dce4ec] pt-5">
            <div className="text-center text-[12px] text-[#647189]">体验账号快捷填充</div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setAccount(demoLoginPrefill.account);
                  setPassword(demoLoginPrefill.password);
                }}
                className={`rounded-[10px] border px-3 py-2 text-left text-[12px] transition ${
                  account === demoLoginPrefill.account
                    ? 'border-[#245ce5]/40 bg-[#e4eeff]/70 text-[#185bb1]'
                    : 'border-[#dce4ec] bg-[#f8fbff] text-[#4f5368] hover:border-[#245ce5]/30'
                }`}
              >
                <div className="font-semibold">多企超管</div>
                <div className="truncate text-[11px] opacity-80">{demoLoginPrefill.account}</div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setAccount('agent@demo.local');
                  setPassword(demoLoginPrefill.password);
                }}
                className={`rounded-[10px] border px-3 py-2 text-left text-[12px] transition ${
                  account === 'agent@demo.local'
                    ? 'border-[#245ce5]/40 bg-[#e4eeff]/70 text-[#185bb1]'
                    : 'border-[#dce4ec] bg-[#f8fbff] text-[#4f5368] hover:border-[#245ce5]/30'
                }`}
              >
                <div className="font-semibold">受限脱敏管家</div>
                <div className="truncate text-[11px] opacity-80">agent@demo.local</div>
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
