// Who may call each server method. See auth.js.

import { Meteor } from "meteor/meteor";

import { index as appIndex } from "/lib/configs/magic/search_levels.js";
import {
  PUBLIC,
  INTERNAL,
  secureMethods,
  searchGuard,
  getUserIDByHandle,
  handleHasContributions,
  requireUser,
  optionalUser,
  requireSelf,
  requireContributor,
  requireReader,
  userForClient,
} from "./auth";

// The contribution's contributor (or an administrator). The method gets the contributor on
// record, whatever the browser sent.
function contributor(options) {
  return {
    async before(invocation, [params = {}, ...rest]) {
      const { contribution } = await requireContributor(
        invocation,
        params.index,
        params.id,
        options
      );
      return [
        {
          ...params,
          contributor: contribution.contributorOnRecord || params.contributor,
        },
        ...rest,
      ];
    },
  };
}

// Anyone for an activated contribution; the contributor, an administrator or the holder of
// the private key for a private one.
const reader = {
  async before(invocation, [params = {}]) {
    await requireReader(invocation, params.index, params.id, params.privateKey);
  },
};

// Contribution files: method(id, user, { privateKey }).
const fileReader = {
  async before(invocation, [id, user, options]) {
    await requireReader(
      invocation,
      appIndex,
      id,
      options && options.privateKey
    );
    return [id, user];
  },
};

function numericIDs(ids) {
  if (!ids.every((id) => /^\d+$/.test(String(id))))
    throw new Meteor.Error("not-authorized", "Unrecognized contribution ID.");
}

// Import settings templates belong to the logged in user: method(user, ...).
const ownTemplates = {
  async before(invocation, [, ...rest]) {
    const user = await optionalUser(invocation);
    return [(user && user.contributor) || "@undefined", ...rest];
  },
};

const administrator = {
  async before(invocation) {
    const user = await requireUser(invocation);
    if (!user.isAdmin)
      throw new Meteor.Error("not-authorized", "Not authorized.");
  },
};

const ownAccount = {
  async before(invocation, [params = {}]) {
    await requireSelf(invocation, params.id);
  },
  after: (invocation, user) => userForClient(invocation, user),
};

// Searches stay in this app's index. See searchGuard in auth.js.
const search = searchGuard(appIndex);

// The columns of the contribution row that esUpdateContributionData may set.
const contributionDataFields = ["lab_names", "funding", "supplemental_links"];

// An activated contribution is the public record: its data, reference and description
// change only through a new version. Its name, lab names, funding and links stay editable.
const published = { allowActivated: false };

export default function () {
  secureMethods({
    // Searching: activated contributions, or private ones by private key.
    esBuckets: search,
    esCount: search,
    esPage: search,
    esScroll: search,
    esScrollByID: {
      before(invocation, [scrollID]) {
        if (typeof scrollID !== "string")
          throw new Meteor.Error("not-authorized", "Unrecognized search.");
      },
    },
    esContributionIDs: search,

    // Private contributions.
    esCreatePrivateContribution: {
      async before(invocation, [params = {}, ...rest]) {
        const user = await requireUser(invocation);
        return [{ ...params, contributor: user.contributor }, ...rest];
      },
    },
    esGetPrivateContributionSummaries: {
      async before(invocation, [params = {}, ...rest]) {
        const user = await requireUser(invocation);
        if (user.isAdmin && params.contributor) return undefined;
        return [{ ...params, contributor: user.contributor }, ...rest];
      },
    },
    esGetPrivateContributionSummary: reader,
    esGetContribution: reader,
    esValidatePrivateContribution: reader,
    esUpdatePrivateContribution: contributor(published),
    esUpdatePrivatePreSummaries: contributor(published),
    esUpdatePrivateSummaries: contributor(published),
    esUpdateContributionName: contributor(),
    esUpdateContributionDescription: contributor(published),
    esUpdateContributionData: {
      // The field name becomes part of the update script.
      async before(invocation, args) {
        const [params = {}] = args;
        if (
          !contributionDataFields.includes(params.field) ||
          !Array.isArray(params.list) ||
          !params.list.every((item) => typeof item === "string") ||
          typeof params.delimiter !== "string"
        )
          throw new Meteor.Error("not-authorized", "Unrecognized field.");
        return contributor().before(invocation, args);
      },
    },
    esUpdateContributionReference: contributor(published),
    esActivateContribution: contributor(published),
    esDeletePrivateContribution: contributor({ allowActivated: false }),
    esDeactivateContribution: administrator,
    esUploadActivatedContributionToS3: administrator,

    // Accounts.
    esPasswordLogIn: {
      logsIn: true,
      after: (invocation, user) =>
        userForClient(invocation, user, { logIn: true }),
    },
    updateUserWithORCID: {
      logsIn: true,
      async before(invocation, [params = {}]) {
        // Refreshing or linking an account is for that account; an ORCID code alone logs in.
        if (params.id !== undefined && params.id !== null)
          await requireSelf(invocation, params.id);
        else if (typeof params.code !== "string" || !params.code)
          throw new Meteor.Error("not-logged-in", "Please log in again.");
      },
      after: (invocation, user, [params = {}]) =>
        userForClient(invocation, user, {
          logIn: !!params.code && (params.id === undefined || params.id === null),
        }),
    },
    esUpdateUser: {
      async before(invocation, [params = {}]) {
        await requireSelf(invocation, params.id);
        if (params.handle !== undefined) {
          // The handle is what contributions are attributed to: it must stay unique, and
          // `user<ID>` is the handle of the account with that ID.
          const handle = String(params.handle).toLowerCase();
          if (!/^[a-z0-9][a-z0-9_.-]*$/.test(handle))
            throw new Meteor.Error(
              "esUpdateUser",
              "The handle may only contain letters, numbers, periods, dashes and underscores."
            );
          const takenBy = await getUserIDByHandle(handle);
          if (takenBy !== undefined && String(takenBy) !== String(params.id))
            throw new Meteor.Error("esUpdateUser", "The handle already exists.");
          // A handle no account has, but with contributions, belongs to their contributor.
          if (takenBy === undefined && (await handleHasContributions(handle)))
            throw new Meteor.Error("esUpdateUser", "The handle already exists.");
        }
        return undefined;
      },
      after: (invocation, user) => userForClient(invocation, user),
    },
    esDisconnectUserORCID: ownAccount,
    // Only whether the handle is taken.
    esGetUserByHandle: {
      after: (invocation, user) =>
        user && user.id ? { handle: user.handle } : undefined,
    },
    esGetUserByID: INTERNAL,
    esGetUserByORCID: INTERNAL,
    esGetUsersByEmail: INTERNAL,
    esNextAvailableHandleFromEmail: INTERNAL,
    esNextAvailableUserID: INTERNAL,
    esCreateUserFromORCID: INTERNAL,
    esUpdateUserORCID: INTERNAL,

    // Files.
    s3ListObjects: INTERNAL,
    s3GetObjectBase64: INTERNAL,
    s3GetObject: INTERNAL,
    s3GetObjectsZip: INTERNAL,
    magicGetPrivateContribution: fileReader,
    magicGetPrivateContributionZip: fileReader,
    magicGetPublicContribution: {
      before: (invocation, [id]) => numericIDs([id]),
    },
    magicGetPublicContributionZip: {
      before: (invocation, [id]) => numericIDs([id]),
    },
    magicGetPublicContributions: {
      before: (invocation, [ids]) => numericIDs([].concat(ids)),
    },
    magicGetPmagPyPlotFiles: {
      before: (invocation, [id]) => numericIDs([id]),
    },

    // Import settings templates.
    createImportSettingsTemplate: ownTemplates,
    saveImportSettingsTemplate: ownTemplates,
    renameImportSettingsTemplate: ownTemplates,
    deleteImportSettingsTemplate: ownTemplates,
    getImportSettingsTemplates: ownTemplates,
  });
}
