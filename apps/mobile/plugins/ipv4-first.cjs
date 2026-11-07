const { withMainApplication } = require('expo/config-plugins');

const MARKER = 'OkHttpClientProvider.setOkHttpClientFactory';

const IMPORTS = `import android.os.Build
import com.facebook.react.modules.network.OkHttpClientFactory
import com.facebook.react.modules.network.OkHttpClientProvider
import java.net.Inet6Address
import java.util.concurrent.TimeUnit
import okhttp3.Dns
`;

const SETUP = `    val userAgent = "Facilitu/\${BuildConfig.VERSION_NAME} (Android \${Build.VERSION.RELEASE}; \${Build.MANUFACTURER} \${Build.MODEL})"
      .filter { it in ' '..'~' }
    ${MARKER}(OkHttpClientFactory {
      OkHttpClientProvider.createClientBuilder(this)
        .connectTimeout(10, TimeUnit.SECONDS)
        .dns(object : Dns {
          override fun lookup(hostname: String) =
            Dns.SYSTEM.lookup(hostname).sortedBy { it is Inet6Address }
        })
        .addInterceptor { chain ->
          val request = chain.request()
          chain.proceed(
            if (request.header("User-Agent") != null) request
            else request.newBuilder().header("User-Agent", userAgent).build()
          )
        }
        .build()
    })
`;

/**
 * Shapes the OkHttp client that fetch and WebSocket share.
 *
 * OkHttp 4 tries one address at a time, in the order the system gives. On a network with broken
 * IPv6 it waits for each IPv6 address to fail before reaching IPv4, which browsers avoid by trying
 * both at once. So IPv4 goes first, IPv6 still follows on networks without IPv4, and no connection
 * attempt waits more than 10 seconds.
 *
 * Without a User-Agent OkHttp sends `okhttp/<version>`, which is what the sessions list showed for
 * Android. Requests now name the app, its version and the device, keeping only printable ASCII
 * because OkHttp rejects anything else in a header.
 */
module.exports = function withIpv4First(config) {
  return withMainApplication(config, (next) => {
    let source = next.modResults.contents;
    if (source.includes(MARKER)) return next;
    source = source.replace('import android.app.Application\n', (line) => `${line}${IMPORTS}`);
    source = source.replace('    loadReactNative(this)\n', (line) => `${SETUP}${line}`);
    if (!source.includes(MARKER) || !source.includes('import okhttp3.Dns')) {
      throw new Error('ipv4-first: MainApplication.kt no longer has the expected shape');
    }
    next.modResults.contents = source;
    return next;
  });
};
