package com.example.restaurant_pos;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.pdf.PdfDocument;
import android.net.Uri;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import android.print.PrintManager;
import android.print.pdf.PrintedPdfDocument;
import androidx.core.content.FileProvider;
import io.flutter.embedding.engine.FlutterEngine;
import io.flutter.plugin.common.MethodChannel;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;

final class Bills extends PrintDocumentAdapter {
    static void register(Activity activity, FlutterEngine engine) {
        new MethodChannel(engine.getDartExecutor().getBinaryMessenger(), "restaurant/bills")
            .setMethodCallHandler((call, result) -> {
                String name = call.argument("name");
                byte[] data = call.argument("data");
                try {
                    if ("share".equals(call.method)) {
                        share(activity, name, data);
                    } else if ("print".equals(call.method)) {
                        PrintManager manager = (PrintManager) activity.getSystemService(Activity.PRINT_SERVICE);
                        int width = call.argument("width");
                        manager.print(name, new Bills(activity, name, data, width),
                            new PrintAttributes.Builder().setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                                .setColorMode(PrintAttributes.COLOR_MODE_MONOCHROME).build());
                    } else {
                        result.notImplemented();
                        return;
                    }
                    result.success(null);
                } catch (ActivityNotFoundException e) {
                    result.error("whatsapp", "Install WhatsApp or WhatsApp Business to send the PDF.", null);
                } catch (IOException | RuntimeException e) {
                    result.error("bill", "Could not open the bill. Check storage and device services.", null);
                }
            });
    }

    private static void share(Activity activity, String name, byte[] data) throws IOException {
        File dir = new File(activity.getCacheDir(), "receipts");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException();
        File[] files = dir.listFiles();
        if (files != null) for (File f : files) {
            if (f.lastModified() < System.currentTimeMillis() - 86400000L) f.delete();
        }
        File file = File.createTempFile(name.replaceAll("[^A-Za-z0-9-]", "_") + "-", ".pdf", dir);
        try (FileOutputStream out = new FileOutputStream(file)) { out.write(data); }
        Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".receipts", file);
        Intent send = new Intent(Intent.ACTION_SEND).setType("application/pdf")
            .putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        send.setClipData(ClipData.newRawUri(name, uri));
        try {
            activity.startActivity(send.setPackage("com.whatsapp"));
        } catch (ActivityNotFoundException missing) {
            activity.startActivity(send.setPackage("com.whatsapp.w4b"));
        }
    }

    private final Activity activity;
    private final String name;
    private final byte[] gray;
    private final int width;
    private int rows, pages, printWidth;
    private PrintAttributes attributes;

    private Bills(Activity activity, String name, byte[] gray, int width) {
        this.activity = activity;
        this.name = name;
        this.gray = gray;
        this.width = width;
    }

    @Override public void onLayout(PrintAttributes old, PrintAttributes current, CancellationSignal cancel,
                                   LayoutResultCallback callback, Bundle extras) {
        if (cancel.isCanceled()) { callback.onLayoutCancelled(); return; }
        attributes = current;
        PrintedPdfDocument pdf = new PrintedPdfDocument(activity, current);
        try {
            Rect area = pdf.getPageContentRect();
            printWidth = Math.min(216, area.width());
            if (printWidth <= 0 || area.height() <= 0) { callback.onLayoutFailed("Check paper size"); return; }
            rows = Math.max(1, area.height() * width / printWidth);
            pages = (gray.length / width + rows - 1) / rows;
            callback.onLayoutFinished(new PrintDocumentInfo.Builder(name + ".pdf")
                .setPageCount(pages).setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).build(),
                !current.equals(old));
        } finally { pdf.close(); }
    }

    @Override public void onWrite(PageRange[] ranges, ParcelFileDescriptor dest, CancellationSignal cancel,
                                  WriteResultCallback callback) {
        ArrayList<PageRange> written = new ArrayList<>();
        PrintedPdfDocument pdf = new PrintedPdfDocument(activity, attributes);
        try (FileOutputStream out = new FileOutputStream(dest.getFileDescriptor())) {
            for (int i = 0; i < pages; i++) {
                if (cancel.isCanceled()) { callback.onWriteCancelled(); return; }
                boolean selected = false;
                for (PageRange range : ranges) if (range.getStart() <= i && i <= range.getEnd()) selected = true;
                if (!selected) continue;
                int height = Math.min(rows, gray.length / width - i * rows);
                int[] pixels = new int[width * height];
                for (int n = 0; n < pixels.length; n++)
                    pixels[n] = 0xff000000 | (gray[i * rows * width + n] & 255) * 0x010101;
                Bitmap image = Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888);
                PdfDocument.Page page = pdf.startPage(i);
                page.getCanvas().drawBitmap(image, null,
                    new Rect(0, 0, printWidth, Math.max(1, height * printWidth / width)),
                    new Paint(Paint.FILTER_BITMAP_FLAG));
                pdf.finishPage(page);
                image.recycle();
                written.add(new PageRange(i, i));
            }
            pdf.writeTo(out);
            callback.onWriteFinished(written.toArray(new PageRange[0]));
        } catch (IOException | RuntimeException e) {
            callback.onWriteFailed("Check printer and paper settings");
        } finally { pdf.close(); }
    }
}
