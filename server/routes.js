import {Picker } from 'meteor/meteorhacks:picker';

import { cvs } from '/lib/modules/er/controlled_vocabularies';
import { svs } from '/lib/modules/er/suggested_vocabularies';
import { methodCodes } from '/lib/configs/magic/method_codes';
import { models } from '/lib/configs/magic/data_models';

// The deployed app has the /MagIC path prefix and Picker sees the request before
// Meteor strips it, so the vocabularies are also served under /MagIC. The FIESTA
// API reads /MagIC/vocabularies/controlled.json and /MagIC/method-codes.json.
['/vocabularies/controlled.json', '/MagIC/vocabularies/controlled.json'].forEach((path) => {
  Picker.route(path, function(params, request, response, next) {
    response.setHeader('Content-Type', "text/plain;charset=utf-8");
    response.statusCode = 200;
    response.end(JSON.stringify(cvs, null, '\t'));
  });
});

['/vocabularies/suggested.json', '/MagIC/vocabularies/suggested.json'].forEach((path) => {
  Picker.route(path, function(params, request, response, next) {
    response.setHeader('Content-Type', "text/plain;charset=utf-8");
    response.statusCode = 200;
    response.end(JSON.stringify(svs, null, '\t'));
  });
});

Picker.route('/MagIC/method-codes.json', function(params, request, response, next) {
  response.setHeader('Content-Type', "text/plain;charset=utf-8");
  response.statusCode = 200;
  response.end(JSON.stringify(methodCodes, null, '\t'));
});

Picker.route('/MagIC/data-models/3.0.json', function(params, request, response, next) {
  response.setHeader('Content-Type', "text/plain;charset=utf-8");
  response.statusCode = 200;
  response.end(JSON.stringify(models['3.0'], null, '\t'));
});