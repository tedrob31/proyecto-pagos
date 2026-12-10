import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'YapeControl — Pagos, Vouchers y Cuadre de Caja',
  description: 'Sistema de control de pagos Yape en tiempo real, validación de vouchers WhatsApp y cuadre de caja.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
