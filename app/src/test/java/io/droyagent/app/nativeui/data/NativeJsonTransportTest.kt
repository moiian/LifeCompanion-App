package io.droyagent.app.nativeui.data

import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NativeJsonTransportTest {
    private data class Wire(val verb:String,val type:String?,val payload:String,val output:Boolean)
    private fun exchange(method:String,body:JSONObject?=null):Wire {
        val host=InetAddress.getByName("127.0.0.1")
        ServerSocket(0,1,host).use { server ->
            server.soTimeout=5000
            val capture=FutureTask {
                server.accept().use { socket ->
                    socket.soTimeout=5000
                    val input=socket.getInputStream().bufferedReader(Charsets.ISO_8859_1)
                    val first=input.readLine().substringBefore(' ')
                    val headers=generateSequence { input.readLine()?.takeIf(String::isNotEmpty) }
                        .associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() }
                    val n=headers["content-length"]?.toInt() ?: 0
                    val bytes=ByteArray(n){ val b=input.read();check(b>=0);b.toByte() }
                    socket.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}".toByteArray())
                    Triple(first,headers["content-type"],bytes.toString(Charsets.UTF_8))
                }
            }
            Thread(capture).apply { isDaemon=true }.start()
            val c=URL("http://127.0.0.1:${server.localPort}/fixture").openConnection() as HttpURLConnection
            try {
                c.connectTimeout=5000;c.readTimeout=5000
                writeNativeJsonRequest(c,method,body)
                assertEquals(200,c.responseCode);c.inputStream.use { it.readBytes() }
                val (verb,type,text)=capture.get(5,TimeUnit.SECONDS)
                return Wire(verb,type,text,c.doOutput)
            } finally { c.disconnect() }
        }
    }

    @Test fun nullPostAndPutSendJsonObjectsNotSyntheticForms() {
        for(verb in listOf("POST","PUT"))
            assertEquals(Wire(verb,"application/json; charset=utf-8","{}",true),exchange(verb))
    }
    @Test fun nullGetAndDeleteNeverEnableOutputOrAdvertiseAForm() {
        for(verb in listOf("GET","DELETE"))
            assertEquals(Wire(verb,null,"",false),exchange(verb))
    }
    @Test fun patchWithNoPayloadWritesTheSameJsonContract() {
        // The desktop JDK rejects PATCH before opening a socket. Exercise the
        // same writer with a connection accepting this Android-supported verb.
        val bytes=java.io.ByteArrayOutputStream()
        val c=object:HttpURLConnection(URL("http://127.0.0.1/fixture")) {
            override fun setRequestMethod(verb:String) { method=verb }
            override fun getOutputStream():java.io.OutputStream=bytes
            override fun connect() {}
            override fun disconnect() {}
            override fun usingProxy()=false
        }
        writeNativeJsonRequest(c,"PATCH",null)
        assertEquals("PATCH",c.requestMethod);assertTrue(c.doOutput)
        assertEquals("application/json; charset=utf-8",c.getRequestProperty("Content-Type"))
        assertEquals("{}",bytes.toString("UTF-8"))
    }

    @Test fun explicitJsonRetainsUnicodeBytesAndMethod() {
        val body=JSONObject().put("text","合成示例")
        assertEquals(Wire("POST","application/json; charset=utf-8",body.toString(),true),exchange("POST",body))
    }
}
