// Monta Toast XML nativo do Windows com a identidade do x-Disk (ícone Gatinho + atribuição).
import { pathToFileURL } from 'url';

export interface DadosNotif {
  titulo: string;
  corpo: string;
  iconePath?: string;
  silent?: boolean;
  atribuicao?: string;
}

const escXml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function montarToastXml(d: DadosNotif): string {
  const img = d.iconePath
    ? `<image placement="appLogoOverride" hint-crop="circle" src="${escXml(pathToFileURL(d.iconePath).href)}"/>`
    : '';
  const attrib = `<text placement="attribution">${escXml(d.atribuicao || 'x-Disk')}</text>`;
  const audio = d.silent ? '<audio silent="true"/>' : '<audio src="ms-winsoundevent:Notification.Default"/>';
  return [
    '<toast>',
    '<visual><binding template="ToastGeneric">',
    img,
    `<text>${escXml(d.titulo)}</text>`,
    `<text>${escXml(d.corpo)}</text>`,
    attrib,
    '</binding></visual>',
    audio,
    '</toast>',
  ].join('');
}
