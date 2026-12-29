// The browser's half of the server-side session (server/methods/auth.js).
//
// Logging in returns a signed token, kept in the `er_session` cookie next to the cookies the
// pages read (`mail_id`, `user_id`, `name`). It is presented whenever the connection is
// (re)established, before any other method is sent, so the server knows who is calling.

import { Meteor } from 'meteor/meteor';
import { DDP } from 'meteor/ddp-client';
import Cookies from 'js-cookie';

const cookieSettings = Meteor.isDevelopment ? {} : { domain: '.earthref.org' };
const sessionCookieSettings = Meteor.isDevelopment
  ? {}
  : { domain: '.earthref.org', secure: true, sameSite: 'lax' };
const SESSION = 'er_session';

function removeCookies() {
  Cookies.remove('mail_id', cookieSettings);
  Cookies.remove('user_id', cookieSettings);
  Cookies.remove('name', cookieSettings);
  Cookies.remove(SESSION, sessionCookieSettings);
}

// Keep the token of a user returned by a log in or account method.
export function saveSession(user) {
  if (user && user.token) Cookies.set(SESSION, user.token, sessionCookieSettings);
}

export function clearSession() {
  removeCookies();
  Meteor.call('erLogOut');
}

function authenticate() {
  const token = Cookies.get(SESSION);
  if (!token) {
    // Logged in before sessions existed, or the session cookie is gone: log in again.
    if (Cookies.get('mail_id') || Cookies.get('user_id')) removeCookies();
    return;
  }
  Meteor.call('erAuthenticate', token, (error, session) => {
    if (error) return; // Tried again on the next reconnect.
    if (session && session.token) {
      if (Cookies.get(SESSION) === token) saveSession(session);
    } else if (Cookies.get(SESSION) === token) {
      // Expired or not recognized: show the pages as logged out.
      removeCookies();
      window.location.reload();
    }
  });
}

let reconnectAuthenticated = false;
DDP.onReconnect(() => {
  reconnectAuthenticated = true;
  authenticate();
});
// The first connection may already be on its way: methods are queued in order.
Meteor.startup(() => {
  if (!reconnectAuthenticated) authenticate();
});
