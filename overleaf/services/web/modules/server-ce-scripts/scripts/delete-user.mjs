import { db } from '../../../app/src/infrastructure/mongodb.mjs'
import UserGetter from '../../../app/src/Features/User/UserGetter.mjs'
import UserDeleter from '../../../app/src/Features/User/UserDeleter.mjs'
import { fileURLToPath } from 'url'
import minimist from 'minimist'

const filename = fileURLToPath(import.meta.url)

async function main() {
  const argv = minimist(process.argv.slice(2), {
    string: ['email'],
    boolean: ['skip-email'],
  })

  const { email, 'skip-email': skipEmail } = argv
  if (!email) {
    console.error(
      `Usage: node ${filename} [--skip-email] --email=joe@example.com

Deletes a user. All users' projects will also be deleted.

Options:
    --email          email address of the user being deleted
    --skip-email    (optional) when present, the user is not notified of the deletion via email
`
    )
    process.exit(1)
  }

  // Without an admin left, /launchpad lets any visitor register as one
  const target = await UserGetter.promises.getUser({ email }, { isAdmin: 1 })
  if (target?.isAdmin) {
    const otherAdmins = await db.users.countDocuments({
      _id: { $ne: target._id },
      isAdmin: true,
      suspended: { $ne: true },
      loginCount: { $gt: 0 },
    })
    if (otherAdmins === 0) {
      console.error(
        `${email} is the last site admin and was not deleted. Create another admin with create-user.mjs --admin, log in with it once, then try again.`
      )
      process.exit(1)
    }
  }

  await new Promise((resolve, reject) => {
    UserGetter.getUser({ email }, { _id: 1 }, function (error, user) {
      if (error) {
        return reject(error)
      }
      if (!user) {
        console.log(
          `user ${email} not in database, potentially already deleted`
        )
        return resolve()
      }
      const options = {
        ipAddress: '0.0.0.0',
        force: true,
        skipEmail,
      }
      UserDeleter.deleteUser(user._id, options, function (err) {
        if (err) {
          return reject(err)
        }
        resolve()
      })
    })
  })
}

main()
  .then(() => {
    console.error('Done.')
    process.exit(0)
  })
  .catch(err => {
    console.error(err)
    process.exit(1)
  })
