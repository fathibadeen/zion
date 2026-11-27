import { Link } from 'react-router-dom';
import { Compass } from 'lucide-react';
import { Button, Card } from '../components/ui';

export default function NotFound() {
  return (
    <div className="grid-lines flex min-h-screen items-center justify-center bg-ink-950 px-4">
      <Card className="max-w-md p-8 text-center">
        <div className="mx-auto w-fit rounded-2xl border border-line/70 bg-ink-800 p-4 text-brand-400">
          <Compass className="h-8 w-8" />
        </div>
        <h1 className="mt-5 text-2xl font-bold text-text-main">الصفحة غير موجودة</h1>
        <p className="mt-2 text-[13.5px] leading-7 text-text-secondary">
          الرابط الذي طلبته غير متوفر — ربما نقلنا الصفحة أو انتهت صلاحيتها.
        </p>
        <Link to="/" className="mt-6 inline-block">
          <Button>العودة للرئيسية</Button>
        </Link>
      </Card>
    </div>
  );
}
