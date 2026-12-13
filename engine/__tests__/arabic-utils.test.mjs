/**
 * اختبارات آلية لتحويل الأرقام المنطوقة واستخراج رقم الجوال.
 * السبب: حجز حُفظ برقم ناقص فعلاً؛ هذه الاختبارات تمنع تكراره.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  digitsFromSpeech, extractSaudiPhone, normalizeSaudiPhone,
  phoneToSpeech, detectConfirmation,
} from '../voice/arabic-utils.js';

describe('تحويل الأرقام المنطوقة', () => {
  test('كلمات مفردة متتابعة', () => {
    assert.equal(digitsFromSpeech('صفر خمسة واحد ثلاثة واحد'), '05131');
  });

  test('أرقام عربية-هندية مكتوبة', () => {
    assert.equal(digitsFromSpeech('٠٥٣١٢٤٣٠٠١'), '0531243001');
  });

  test('العشرات المعطوفة بـ«و»', () => {
    assert.equal(digitsFromSpeech('خمسة صفر واحد وثلاثين'), '50130');
  });

  test('«أحد عشر» مكتوبة كلمتين', () => {
    assert.equal(digitsFromSpeech('اتصل احد عشر مره'), '11');
  });

  test('الرقم المكتوب يبقى بصفرِه الأول', () => {
    assert.equal(digitsFromSpeech('0531243001'), '0531243001');
  });

  test('كلام بلا أرقام → سلسلة فارغة', () => {
    assert.equal(digitsFromSpeech('أبغى موعد بكرة'), '');
  });
});

describe('استخراج رقم الجوال', () => {
  test('جوال منطوق كلمات كاملة', () => {
    const text = 'رقمي صفر خمسة ثلاثة واحد اثنين اربعة ثلاثة صفر صفر واحد';
    assert.equal(extractSaudiPhone(text), '0531243001');
  });

  test('جوال مكتوب', () => {
    assert.equal(extractSaudiPhone('0531243001'), '0531243001');
  });

  test('صيغة دولية 966', () => {
    assert.equal(extractSaudiPhone('966531243001'), '0531243001');
    assert.equal(extractSaudiPhone('+966 53 124 3001'), '0531243001');
    assert.equal(extractSaudiPhone('00966531243001'), '0531243001');
  });

  test('الرقم داخل جملة فيها وقت لا يلتصق بالوقت', () => {
    // الخطأ السابق: «7» + الرقم = 11 رقماً فيُرفض الرقم الصحيح
    assert.equal(extractSaudiPhone('الخميس الساعة 7 ورقمي 0531243001'), '0531243001');
  });

  test('جوال منطوق مع وقت في نفس الجملة', () => {
    const text = 'بكرة الساعة 5 ورقمي صفر خمسة ثلاثة واحد اثنين اربعة ثلاثة صفر صفر واحد';
    assert.equal(extractSaudiPhone(text), '0531243001');
  });

  test('رقم ناقص → null (لا نحفظ رقماً مبتوراً)', () => {
    assert.equal(extractSaudiPhone('خمسة صفر واحد'), null);
    assert.equal(extractSaudiPhone('0531243'), null);
  });

  test('بلا رقم → null', () => {
    assert.equal(extractSaudiPhone('أبغى موعد بكرة'), null);
    assert.equal(extractSaudiPhone(''), null);
  });

  test('توحيد الصيغة', () => {
    assert.equal(normalizeSaudiPhone('531243001'), '0531243001');
    assert.equal(normalizeSaudiPhone('5012345678'), null);
  });

  test('قراءة الرقم كلمات للتأكيد', () => {
    assert.equal(phoneToSpeech('0531243001'),
      'صفر خمسة ثلاثة واحد اثنين أربعة ثلاثة صفر صفر واحد');
  });
});

describe('فهم جواب التأكيد', () => {
  test('موافقة', () => {
    for (const text of ['نعم', 'أيوه أكيد', 'صح', 'تمام', 'موافق', 'ايه نعم']) {
      assert.equal(detectConfirmation(text), 'yes', text);
    }
  });

  test('رفض أو تصحيح', () => {
    for (const text of ['لا', 'لا الخميس مو الأربعاء', 'مو صح', 'غلط', 'انتظر']) {
      assert.equal(detectConfirmation(text), 'no', text);
    }
  });

  test('كلام آخر ليس جواباً', () => {
    for (const text of ['أبغى أعدل الوقت', 'وكم السعر', '']) {
      assert.equal(detectConfirmation(text), null, text);
    }
  });
});
