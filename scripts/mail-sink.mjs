// The smallest SMTP server, for checks only: takes one mail at a time and
// keeps what it arrived as. Nothing here delivers anything anywhere.
//
//   const sink = await startMailSink();   // sink.port, sink.mails, sink.close()
import { createServer } from "node:net";

export async function startMailSink() {
  const mails = [];
  const server = createServer((socket) => {
    let pending = "", body = null, envelope = {};
    socket.write("220 sink.test ESMTP\r\n");
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      pending += chunk;
      // After DATA everything is the message until a line with a lone dot.
      if (body !== null) {
        body += pending;
        pending = "";
        const end = body.indexOf("\r\n.\r\n");
        if (end < 0) return;
        mails.push({ ...envelope, raw: body.slice(0, end) });
        envelope = {};
        body = null;
        socket.write("250 queued as 1\r\n");
        return;
      }
      let index;
      while ((index = pending.indexOf("\r\n")) >= 0) {
        const line = pending.slice(0, index);
        pending = pending.slice(index + 2);
        const verb = line.split(" ")[0].toUpperCase(),
          rest = line.slice(line.indexOf(" ") + 1);
        if (verb === "EHLO")
          socket.write(
            "250-sink.test\r\n250-8BITMIME\r\n250-SIZE 10485760\r\n250 SMTPUTF8\r\n",
          );
        else if (verb === "DATA") {
          body = "";
          socket.write("354 go ahead\r\n");
        } else if (verb === "QUIT") {
          socket.end("221 bye\r\n");
          return;
        } else {
          if (verb === "MAIL" || verb === "RCPT")
            envelope[verb === "MAIL" ? "from" : "to"] = rest;
          socket.write("250 ok\r\n");
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    mails,
    port: server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
