/** 注册或重设密码之后给出的恢复码：没有手机号和邮箱，忘了密码全靠它 */
import React, { useState } from 'react';
import { LoginPet } from './LoginPet';

export function RecoveryCard({ name, code, leaving, onDone }: { name: string; code: string; leaving: boolean; onDone: () => void }) {
  const [saved, setSaved] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setSaved('已复制，找个安全的地方存好');
    } catch {
      // http 网址下浏览器不给剪贴板，选中文字让用户自己复制
      const el = document.getElementById('rcode');
      if (el) getSelection()?.selectAllChildren(el);
      setSaved('已选中，按 Ctrl+C 复制');
    }
  };
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`PPT Workbench 恢复码\r\n\r\n账号：${name}\r\n恢复码：${code}\r\n网址：${location.origin}\r\n\r\n忘记密码时，在登录页点「忘记密码」，用它设一个新密码。用过一次会换新的。\r\n`], { type: 'text/plain;charset=utf-8' }));
    a.download = `PPT Workbench 恢复码 ${name}.txt`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    setSaved('已下载，找个安全的地方存好');
  };
  return (
    <section className="rcard" aria-labelledby="rcard-t">
      <div className="pet"><LoginPet pose="star" look={{ x: 0, y: 0 }} /></div>
      <h2 id="rcard-t">收好你的恢复码</h2>
      <p>忘记密码时，用它就能重设。只显示这一次。</p>
      <div className="rcode" id="rcode" role="img" aria-label={code}>
        {code.split('-').map((part, i) => (
          <React.Fragment key={i}>
            {i ? <s>-</s> : null}
            <span>{[...part].map((c, k) => <b key={k} style={{ '--i': i * 4 + k } as React.CSSProperties}>{c}</b>)}</span>
          </React.Fragment>
        ))}
      </div>
      <div className="racts">
        <button type="button" onClick={() => void copy()}>复制</button>
        <button type="button" onClick={download}>下载成文件</button>
        <span role="status">{saved}</span>
      </div>
      <button type="button" className="go ready" style={{ '--p': 1 } as React.CSSProperties} onClick={onDone} disabled={leaving}>
        <em aria-hidden="true">{Array.from({ length: 26 }, (_, i) => <i key={i} style={{ '--i': i } as React.CSSProperties} />)}</em>
        <span>{leaving ? `欢迎，${name}` : '存好了，开始用'}</span>
      </button>
    </section>
  );
}
