import { Check, Copy } from 'lucide-react';
import { useState } from 'react';

const ENV_SNIPPET = `TELEGRAM_API_ID=12345678
TELEGRAM_API_HASH=your_api_hash_from_my_telegram_org
TELEGRAM_SESSION=your_generated_string_session`;

const SESSION_SCRIPT = `node --input-type=module -e "
import readline from 'node:readline/promises';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const apiId = Number(await rl.question('API ID: '));
const apiHash = await rl.question('API Hash: ');
const client = new TelegramClient(new StringSession(''), apiId, apiHash, { connectionRetries: 5 });
await client.start({
  phoneNumber: () => rl.question('Phone number: '),
  phoneCode: () => rl.question('Telegram code: '),
  password: () => rl.question('2FA password (optional): '),
  onError: (err) => console.error(err),
});
console.log('\\nTELEGRAM_SESSION=' + client.session.save());
await client.disconnect();
rl.close();
"`;

interface SetupGuideProps {
  mtprotoConfigured: boolean | null;
}

export function SetupGuide({ mtprotoConfigured }: SetupGuideProps) {
  const [copiedId, setCopiedId] = useState<'env' | 'script' | null>(null);

  const handleCopy = async (id: 'env' | 'script', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  return (
    <section
      id="setup-guide"
      className="py-12 border-t border-[#E4E7EC]"
    >
      <div className="max-w-[760px]">
        <h2 className="text-2xl font-semibold text-[#0F172A] tracking-tight">
          Server Setup Guide
        </h2>
        <p className="text-sm sm:text-[15px] text-[#475569] mt-2 leading-relaxed">
          Public Telegram web pages return profile metadata only. To read active and pinned profile
          stories and stream original media files, configure these three server-side environment
          variables on your host.
          {mtprotoConfigured === true ? ' This server already has Telegram MTProto configured.' : ''}
        </p>

        <ol className="mt-8 space-y-6">
          <li className="flex gap-4">
            <span className="font-mono text-sm text-[#64748B] shrink-0 pt-0.5 tabular-nums">01.</span>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-[#0F172A]">
                Create Telegram API credentials
              </h3>
              <p className="text-sm text-[#475569] mt-1 leading-relaxed">
                Sign in at{' '}
                <a
                  href="https://my.telegram.org"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#0077B6] hover:underline"
                >
                  my.telegram.org
                </a>
                , open API development tools, and note your numeric API ID and API Hash.
              </p>
            </div>
          </li>

          <li className="flex gap-4">
            <span className="font-mono text-sm text-[#64748B] shrink-0 pt-0.5 tabular-nums">02.</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-[#0F172A]">
                  Generate a session string locally
                </h3>
                <button
                  type="button"
                  onClick={() => handleCopy('script', SESSION_SCRIPT)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#475569] hover:text-[#0F172A] cursor-pointer whitespace-nowrap shrink-0"
                >
                  {copiedId === 'script' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#15803D]" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy command
                    </>
                  )}
                </button>
              </div>
              <pre className="mt-2.5 bg-[#0F172A] text-[#E2E8F0] rounded-lg p-4 overflow-x-auto text-xs font-mono leading-relaxed">
                <code>{SESSION_SCRIPT}</code>
              </pre>
            </div>
          </li>

          <li className="flex gap-4">
            <span className="font-mono text-sm text-[#64748B] shrink-0 pt-0.5 tabular-nums">03.</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-[#0F172A]">
                  Add secrets to your server environment
                </h3>
                <button
                  type="button"
                  onClick={() => handleCopy('env', ENV_SNIPPET)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#475569] hover:text-[#0F172A] cursor-pointer whitespace-nowrap shrink-0"
                >
                  {copiedId === 'env' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#15803D]" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy keys
                    </>
                  )}
                </button>
              </div>
              <p className="text-sm text-[#475569] mt-1 leading-relaxed">
                Store these values strictly in your host&apos;s server-side Secrets panel or `.env` file.
                Credentials are never sent to the browser or exposed in client code.
              </p>
              <pre className="mt-2.5 bg-[#FFFFFF] border border-[#E4E7EC] text-[#0F172A] rounded-lg p-4 overflow-x-auto text-xs font-mono leading-relaxed">
                <code>{ENV_SNIPPET}</code>
              </pre>
            </div>
          </li>
        </ol>
      </div>
    </section>
  );
}
